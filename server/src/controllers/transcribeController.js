'use strict';

/**
 * transcribeController — Phase 7 / P0-1C-Fix-A
 *
 * POST /api/transcribe   (application/json)
 *
 * Body:
 *   objectKey      {string}  S3 object key from the preceding upload step.
 *   consentEventId {string}  Server-issued RecordingConsent _id (required).
 *
 * Enforcement:
 *   1. Validates objectKey and consentEventId format.
 *   2. Loads the RecordingConsent document and verifies:
 *        • userId === req.user.id    (token-authenticated owner)
 *        • status === 'pending'      (not already linked)
 *        • uploadedObjectKey === objectKey  (S3 key was uploaded for THIS event;
 *              prevents an attacker from substituting a different audio file
 *              after obtaining a legitimate consent event ID)
 *   3. Only then starts the AWS Transcribe job.
 *
 * F-12 — Transcription failure cleanup:
 *   If the Transcribe job fails or times out, the S3 audio object is deleted
 *   using the server-authoritative key stored on the consent event
 *   (consentEvent.uploadedObjectKey).  Deletion is awaited so the outcome is
 *   captured in the log before the error response is sent.  A deletion failure
 *   does not alter the error response — the original transcription error is
 *   always returned to the caller.
 *
 * Retry safety:
 *   After a transcription failure the doctor must restart the entire consent →
 *   upload → transcribe workflow.  There is no server-side state that allows
 *   resuming from a failed Transcribe job, so deleting the audio is safe.
 *   A subsequent retry will re-upload a new audio object under a new S3 key.
 *
 * Status is NOT changed here on success — the event stays 'pending' so
 * transcription retries remain safe (upload retry overwrites uploadedObjectKey).
 * Linking happens atomically at POST /api/consultations.
 */

const mongoose            = require('mongoose');
const RecordingConsent    = require('../models/RecordingConsent');
const { transcribeAudio } = require('../services/transcribeService');
const { deleteAudioObject } = require('../services/s3Service');

async function postTranscription(req, res) {
  const { objectKey, consentEventId } = req.body ?? {};

  // ── 1. Validate objectKey ────────────────────────────────────────────────
  if (!objectKey) {
    return res.status(400).json({
      success: false,
      message: 'S3 object key is required.',
    });
  }

  // ── 2. Validate consentEventId ──────────────────────────────────────────
  if (!consentEventId) {
    return res.status(400).json({
      success: false,
      message: 'consentEventId is required.',
    });
  }

  if (!mongoose.isValidObjectId(consentEventId)) {
    return res.status(400).json({
      success: false,
      message: 'consentEventId is not a valid ID.',
    });
  }

  try {
    // ── 3. Verify the consent event ─────────────────────────────────────
    // The query also checks uploadedObjectKey so that:
    //   (a) the objectKey was genuinely produced by POST /api/audio for this event
    //   (b) an attacker who guesses an objectKey cannot transcribe it without a
    //       matching consent event that explicitly recorded that key
    const consentEvent = await RecordingConsent.findOne({
      _id:               consentEventId,
      userId:            req.user.id,
      status:            'pending',
      uploadedObjectKey: objectKey,     // S3 key must match the uploaded object
    });

    if (!consentEvent) {
      return res.status(400).json({
        success: false,
        message: 'Recording consent event not found, does not belong to this user, has already been used, or the S3 object key does not match the upload.',
      });
    }

    // ── 4. Start AWS Transcribe job ─────────────────────────────────────
    let result;
    try {
      result = await transcribeAudio(objectKey);
    } catch (transcribeError) {
      // ── F-12: clean up S3 audio on transcription failure ──────────────
      //
      // The Transcribe job either never started, failed, or timed out.
      // The doctor must restart the full consent → upload → transcribe
      // workflow — there is no resumable server-side state.  Deleting the
      // S3 object is safe and prevents indefinite PHI accumulation.
      //
      // We use consentEvent.uploadedObjectKey (server-authoritative) rather
      // than the client-supplied objectKey; both are equal at this point
      // (verified above) but using the DB value is the right trust model.
      //
      // Deletion is awaited so the outcome is captured in the log before the
      // error response is returned.  A deletion failure never changes the
      // response — the caller always receives the transcription error.
      const keyToDelete = consentEvent.uploadedObjectKey;
      if (keyToDelete) {
        try {
          await deleteAudioObject(keyToDelete);
          console.log(
            `[transcribeController] S3 object deleted after transcription failure ` +
            `(consent: ${consentEvent._id})`
          );
        } catch (deleteError) {
          // Log without exposing the full key (PHI risk) or internal details.
          console.error(
            `[transcribeController] S3 deletion failed after transcription failure ` +
            `(consent: ${consentEvent._id}):`,
            deleteError.message
          );
        }
      }

      console.error('[transcribeController] transcription failed:', transcribeError.message);
      return res.status(500).json({
        success: false,
        message: 'Transcription failed. Please try again.',
      });
    }

    return res.json({
      success: true,
      ...result,
    });
  } catch (error) {
    console.error('[transcribeController] unexpected error:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Transcription failed. Please try again.',
    });
  }
}

module.exports = { postTranscription };
