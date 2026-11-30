'use strict';

const { extractClinicalNote } = require('../services/bedrockService');
const { deleteAudioObject }   = require('../services/s3Service');
const RecordingConsent        = require('../models/RecordingConsent');

/**
 * POST /api/extract-note
 * Body: { "transcript": "...", "objectKey": "consultations/abc.webm" }
 *
 * objectKey is optional. When present and extraction succeeds, the temporary
 * S3 audio object is deleted — but ONLY after the server confirms the key is
 * associated with a RecordingConsent document belonging to req.user.id.
 *
 * Security fix (F-01): the client-supplied objectKey is never blindly trusted
 * for deletion. Before calling deleteAudioObject, the server verifies:
 *   1. A RecordingConsent document exists with uploadedObjectKey === objectKey.
 *   2. That document belongs to the authenticated doctor (userId === req.user.id).
 *
 * If verification fails (unknown key, wrong doctor, or no matching consent),
 * deletion is silently skipped — the note extraction response is unaffected.
 * This avoids leaking whether a foreign object key exists while ensuring no
 * unauthorised deletion can be triggered by a client-supplied value.
 *
 * Response: { "success": true, "note": { ...structured clinical note... } }
 */
async function postExtractNote(req, res) {
  const { transcript, objectKey } = req.body;

  if (!transcript || typeof transcript !== 'string' || transcript.trim() === '') {
    return res.status(400).json({
      success: false,
      message: 'Request body must contain a non-empty "transcript" string.',
    });
  }

  try {
    const note = await extractClinicalNote(transcript.trim());

    // ── S3 audio cleanup (ownership-verified) ───────────────────────────────
    // Deletion is triggered ONLY here — after BOTH transcription (which ran
    // in the previous /api/transcribe step) AND Bedrock extraction have
    // succeeded. If we reach this line, the full processing pipeline is done.
    //
    // F-01 fix: before deleting, verify the objectKey is associated with a
    // RecordingConsent document that belongs to the authenticated doctor.
    // If verification fails we skip deletion silently — the response is never
    // affected by a deletion failure, and we do not reveal whether a foreign
    // key exists in S3.
    if (objectKey && typeof objectKey === 'string' && objectKey.trim()) {
      const trimmedKey = objectKey.trim();

      // Ownership check: the RecordingConsent must belong to req.user.id and
      // carry exactly this uploadedObjectKey.  We do not filter by status
      // here because by the time extraction succeeds the event may be in
      // 'pending', 'claiming', or 'linked' state — all are valid pipeline
      // states for a key that legitimately belongs to this doctor.
      //
      // This entire block is wrapped in its own try/catch so that a transient
      // DB error or any unexpected throw can never affect the HTTP response —
      // the extraction note is already computed and must be returned.
      try {
        const consentForKey = await RecordingConsent.findOne({
          uploadedObjectKey: trimmedKey,
          userId:            req.user.id,
        });

        if (consentForKey) {
          // Key is verified — safe to delete.
          // Fire-and-forget: do not await so the HTTP response is not delayed
          // by a potentially slow S3 DeleteObject round-trip.
          deleteAudioObject(trimmedKey).catch((err) => {
            // deleteAudioObject already swallows errors internally; this is a
            // belt-and-suspenders guard in case of an unexpected throw.
            console.error('[bedrockController] unexpected deletion error:', err.message);
          });
        } else {
          // Key not found in this doctor's consent records.  Skip deletion and
          // log a warning so the event can be investigated if needed.
          console.warn(
            `[bedrockController] objectKey not found in consent records for user ${req.user.id} ` +
            `— deletion skipped (key: ${trimmedKey})`
          );
        }
      } catch (lookupErr) {
        // A DB error during the ownership check must never affect the
        // extraction response.  Log and skip deletion.
        console.error(
          '[bedrockController] consent ownership check failed — deletion skipped:',
          lookupErr.message
        );
      }
    }

    return res.json({
      success: true,
      note,
    });
  } catch (error) {
    // Bedrock failed — do NOT delete the audio (objectKey not touched here).
    // Log only the error name and message for server diagnostics — never the
    // full AWS SDK error object, which may contain request IDs or internal details.
    console.error('[bedrockController] extractClinicalNote failed:', error.name, error.message);

    // Return a safe generic message.  AWS SDK error names (ValidationException,
    // AccessDeniedException, etc.) are not forwarded to the client because they
    // reveal information about IAM permissions and service configuration.
    const statusCode =
      error.name === 'ThrottlingException' ? 429 : 500;

    return res.status(statusCode).json({
      success: false,
      message: statusCode === 429
        ? 'Note extraction service is busy. Please try again in a moment.'
        : 'Failed to extract clinical note from transcript.',
    });
  }
}

module.exports = { postExtractNote };
