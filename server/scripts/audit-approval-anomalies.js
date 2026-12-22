'use strict';

/**
 * audit-approval-anomalies.js — read-only premature-approval audit
 *
 * Reports AGGREGATE COUNTS ONLY.  No patient identifiers, note contents,
 * transcripts, doctor names, or document IDs are printed, in line with the
 * requirement not to expose patient information in logs or reports.
 *
 * Signatures reported:
 *   total                        — consultation documents counted
 *   drafts                       — status 'draft'
 *   approved                     — status 'approved'
 *   approved_missing_metadata    — approved without approvedAt and/or approvedBy
 *                                  (structurally invalid approvals)
 *   approved_created_instantly   — approved docs whose approvedAt is within
 *                                  2 seconds of createdAt.  The historical
 *                                  create-time approval path (now removed)
 *                                  produced this fingerprint exactly; a very
 *                                  fast legitimate approve-after-save can too,
 *                                  so treat this cohort as REVIEW CANDIDATES,
 *                                  not proven incidents.
 *
 * Usage:  node scripts/audit-approval-anomalies.js
 * Exit code 0 even when anomalies are found (report-only).  Non-zero only on
 * connection failure so CI/ops can distinguish "audited" from "not audited".
 */

const mongoose = require('mongoose');
const Consultation = require('../src/models/Consultation');
const { mongodbUri } = require('../src/config/env');

const TIMEOUT_MS = 20000;

(async () => {
  let conn;
  try {
    conn = await mongoose.connect(mongodbUri, { serverSelectionTimeoutMS: TIMEOUT_MS });
  } catch (err) {
    console.error('AUDIT NOT COMPLETED — could not connect to MongoDB:', err.message);
    process.exitCode = 2;
    return;
  }

  try {
    const total = await Consultation.countDocuments({});
    const drafts = await Consultation.countDocuments({ status: 'draft' });
    const approved = await Consultation.countDocuments({ status: 'approved' });

    const approvedMissingMetadata = await Consultation.countDocuments({
      status: 'approved',
      $or: [
        { approvedAt: null },
        { approvedBy: null },
      ],
    });

    // Create-time approval fingerprint: finalized in the same instant the
    // document was created (window widened to 2s for clock granularity).
    const approvedCreatedInstantly = await Consultation.countDocuments({
      status: 'approved',
      approvedAt: { $ne: null },
      $expr: {
        $lte: [
          { $abs: { $subtract: ['$approvedAt', '$createdAt'] } },
          2000,
        ],
      },
    });

    console.log('premature-approval audit (aggregate counts only)');
    console.log(`total=${total}`);
    console.log(`drafts=${drafts}`);
    console.log(`approved=${approved}`);
    console.log(`approved_missing_metadata=${approvedMissingMetadata}`);
    console.log(`approved_created_instantly_review_candidates=${approvedCreatedInstantly}`);
    console.log('note: instant-window matches are REVIEW CANDIDATES, not proof of incident.');
  } catch (err) {
    console.error('AUDIT NOT COMPLETED — query failure:', err.message);
    process.exitCode = 2;
  } finally {
    await mongoose.disconnect().catch(() => {});
  }
})();
