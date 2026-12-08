import test from 'node:test';
import assert from 'node:assert/strict';

import { VALIDATION_OUTCOME } from '../src/core/schema.js';
import { createSampleWorld } from '../src/core/sampleWorld.js';
import { localToWorld, worldToLocal } from '../src/core/transforms.js';
import {
  applyAuthorEdit,
  cancelCandidatePreview,
  commitCandidatePreview,
} from '../src/core/persistence.js';
import { applySafeRepair, validateWorld } from '../src/core/validation.js';
import {
  exportWorldJson,
  importWorldJson,
  previewStructuredPatch,
} from '../src/core/patch.js';

test('Sample canonical world validates as VALID', () => {
  const world = createSampleWorld();
  const res = validateWorld(world);
  assert.equal(res.outcome, VALIDATION_OUTCOME.VALID);
  assert.equal(res.invalidCount, 0);
  assert.equal(res.implausibleCount, 0);
});

test('Hierarchical parent-child transforms round-trip accurately with rotation', () => {
  const world = createSampleWorld();
  // furn_anchor_bar -> site_rusty_anchor (rot 15) -> set_oakhaven -> land_aldermere
  const wp = localToWorld(world, 'furn_anchor_bar', 2, 3);
  const lp = worldToLocal(world, 'furn_anchor_bar', wp.x, wp.y);
  assert.ok(Math.abs(lp.x - 2) < 1e-6);
  assert.ok(Math.abs(lp.y - 3) < 1e-6);
});

test('Candidate preview cancellation leaves canonical world untouched', () => {
  const world = createSampleWorld();
  const preview = previewStructuredPatch(world, {
    summary: 'Disposable preview',
    operations: [
      { op: 'updateFields', entityId: 'set_redford', fields: { approxPopulation: 999 } },
    ],
  });
  assert.equal(preview.candidateWorld.settlements[1].approxPopulation, 999);
  const restored = cancelCandidatePreview(preview);
  assert.equal(restored.settlements[1].approxPopulation, 320);
  assert.equal(world.settlements[1].approxPopulation, 320);
});

test('Protected / authored fields survive non-destructive patches', () => {
  const world = createSampleWorld();
  const edited = applyAuthorEdit(world, 'set_redford', { name: 'Redford Authored' }, { protect: true });

  const preview = previewStructuredPatch(edited, {
    summary: 'Regen attempt',
    operations: [
      {
        op: 'updateFields',
        entityId: 'set_redford',
        fields: { name: 'Overwritten Name', approxPopulation: 510 },
      },
    ],
  });

  assert.ok(preview.conflicts.some((c) => c.entityId === 'set_redford' && c.field === 'name'));
  const commit = commitCandidatePreview(preview);
  assert.equal(commit.committed, true);
  const redford = commit.world.settlements.find((s) => s.id === 'set_redford');
  assert.equal(redford.name, 'Redford Authored');
  assert.equal(redford.approxPopulation, 510);
});

test('STRUCTURALLY INVALID blocks commit while IMPLAUSIBLE-BUT-ALLOWED allows Save & Keep and safe repair', () => {
  const world = createSampleWorld();

  const invalidPreview = previewStructuredPatch(world, {
    summary: 'Broken parent ref',
    operations: [
      { op: 'updateFields', entityId: 'site_rusty_anchor', fields: { 'transform.parentId': 'missing_id' } },
    ],
  });
  assert.equal(invalidPreview.validation.outcome, VALIDATION_OUTCOME.INVALID);
  const blockedCommit = commitCandidatePreview(invalidPreview);
  assert.equal(blockedCommit.committed, false);

  const implausiblePreview = previewStructuredPatch(world, {
    summary: 'Unsearched container with contents',
    operations: [
      { op: 'updateFields', entityId: 'cont_anchor_larder', fields: { contents: ['Hardtack'] } },
    ],
  });
  assert.equal(implausiblePreview.validation.outcome, VALIDATION_OUTCOME.IMPLAUSIBLE);
  const allowedCommit = commitCandidatePreview(implausiblePreview);
  assert.equal(allowedCommit.committed, true);

  const issue = allowedCommit.validation.issues[0];
  const repaired = applySafeRepair(allowedCommit.world, issue);
  assert.equal(validateWorld(repaired).outcome, VALIDATION_OUTCOME.VALID);
});

test('Bidirectional Editor <-> Campaign JSON round-trip preserves identities, protection, daypart, and knowledge', () => {
  const editorWorld = createSampleWorld();
  const json1 = exportWorldJson(editorWorld);
  const campaignImport = importWorldJson(json1);
  assert.equal(campaignImport.ok, true);

  // Simulate Campaign edits: change daypart & reveal sunken vault
  const campaignWorld = campaignImport.world;
  campaignWorld.meta.activeDaypart = 'Night';
  const vault = campaignWorld.sites.find((s) => s.id === 'site_sunken_vault');
  vault.knowledge.revealed = true;

  const json2 = exportWorldJson(campaignWorld);
  const editorReimport = importWorldJson(json2);
  assert.equal(editorReimport.ok, true);
  assert.equal(editorReimport.world.meta.activeDaypart, 'Night');
  assert.equal(
    editorReimport.world.sites.find((s) => s.id === 'site_sunken_vault').knowledge.revealed,
    true
  );
  assert.deepEqual(
    editorReimport.world.sites.find((s) => s.id === 'site_rusty_anchor').protectedFields,
    editorWorld.sites.find((s) => s.id === 'site_rusty_anchor').protectedFields
  );
});
