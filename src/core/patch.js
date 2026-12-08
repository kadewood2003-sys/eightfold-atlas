/**
 * Structured Patch & Bidirectional JSON Round-Trip Engine.
 * Used identically by native generators, manual edits, and optional external AI patches.
 */

import {
  DAYPARTS,
  ENTITY_COLLECTIONS,
  PERSISTENCE,
  findEntityRef,
} from './schema.js';
import {
  cloneWorld,
  createCandidatePreview,
  mergeEntityRespectingProtection,
  protectFields,
} from './persistence.js';
import { validateWorld } from './validation.js';

const TYPE_TO_COLLECTION = Object.fromEntries(
  ENTITY_COLLECTIONS.map((c) => [c.type, c.key])
);

function setNestedField(obj, pathStr, value) {
  const parts = String(pathStr).split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const p = parts[i];
    if (cur[p] == null || typeof cur[p] !== 'object') cur[p] = {};
    cur = cur[p];
  }
  cur[parts[parts.length - 1]] = value;
}

/**
 * Preview a structured patch envelope against canonicalWorld without mutating it.
 * Supported operations:
 * - { op: 'upsertEntity', entity }
 * - { op: 'updateFields', entityId, fields: { 'a.b': val }, protect?: boolean }
 * - { op: 'removeEntity', entityId }
 * - { op: 'setDaypart', daypart }
 * - { op: 'setKnowledge', entityId, knowledge: { revealed, gmOnly, playerLabel, gmNotes, playerNotes } }
 */
export function previewStructuredPatch(
  canonicalWorld,
  patchEnvelope,
  { allowReplaceProtected = false } = {}
) {
  const candidate = cloneWorld(canonicalWorld);
  const conflicts = [];
  const ops = Array.isArray(patchEnvelope?.operations) ? patchEnvelope.operations : [];

  for (const op of ops) {
    if (!op || typeof op !== 'object') continue;

    if (op.op === 'upsertEntity' && op.entity) {
      const colKey = TYPE_TO_COLLECTION[op.entity.entityType];
      if (!colKey || !Array.isArray(candidate[colKey])) {
        throw new Error(`Unsupported entityType "${op.entity.entityType}" in patch.`);
      }
      const existingRef = findEntityRef(candidate, op.entity.id);
      if (existingRef) {
        const { entity: merged, conflicts: c } = mergeEntityRespectingProtection(
          existingRef.entity,
          op.entity,
          { allowReplaceProtected }
        );
        conflicts.push(...c);
        candidate[existingRef.collectionKey][existingRef.index] = merged;
      } else {
        const inserted = JSON.parse(JSON.stringify(op.entity));
        if (!inserted.persistence) inserted.persistence = PERSISTENCE.CANDIDATE;
        candidate[colKey].push(inserted);
      }
    } else if (op.op === 'updateFields' && op.entityId) {
      const ref = findEntityRef(candidate, op.entityId);
      if (!ref) {
        conflicts.push({
          entityId: op.entityId,
          entityName: op.entityId,
          field: '*',
          reason: `Target entity "${op.entityId}" not found for updateFields.`,
        });
        continue;
      }
      const protectedSet = new Set(ref.entity.protectedFields || []);
      const touchedPaths = [];
      for (const [k, v] of Object.entries(op.fields || {})) {
        if (!allowReplaceProtected && protectedSet.has(k)) {
          conflicts.push({
            entityId: ref.entity.id,
            entityName: ref.entity.name,
            field: k,
            reason: `Protected field "${k}" preserved against patch overwrite.`,
          });
          continue;
        }
        setNestedField(ref.entity, k, v);
        touchedPaths.push(k);
      }
      if (op.protect) {
        protectFields(ref.entity, touchedPaths);
      }
    } else if (op.op === 'removeEntity' && op.entityId) {
      const ref = findEntityRef(candidate, op.entityId);
      if (!ref) continue;
      if (!allowReplaceProtected && ref.entity.persistence === PERSISTENCE.PROTECTED) {
        conflicts.push({
          entityId: ref.entity.id,
          entityName: ref.entity.name,
          field: '*',
          reason: 'Protected entity cannot be removed unless explicit replacement is allowed.',
        });
        continue;
      }
      candidate[ref.collectionKey].splice(ref.index, 1);
    } else if (op.op === 'setDaypart' && DAYPARTS.includes(op.daypart)) {
      candidate.meta.activeDaypart = op.daypart;
    } else if (op.op === 'setKnowledge' && op.entityId) {
      const ref = findEntityRef(candidate, op.entityId);
      if (ref) {
        ref.entity.knowledge = {
          ...ref.entity.knowledge,
          ...(op.knowledge || {}),
        };
      }
    }
  }

  return createCandidatePreview(canonicalWorld, candidate, {
    summary: patchEnvelope?.summary || `Patch (${ops.length} operation${ops.length === 1 ? '' : 's'})`,
    scope: patchEnvelope?.scope || 'patch',
    conflicts,
  });
}

export function exportWorldJson(world) {
  return JSON.stringify(world, null, 2);
}

export function importWorldJson(jsonText) {
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    return {
      ok: false,
      world: null,
      validation: null,
      error: `Invalid JSON: ${err.message}`,
    };
  }
  const validation = validateWorld(parsed);
  return {
    ok: validation.outcome !== 'STRUCTURALLY INVALID',
    world: parsed,
    validation,
    error:
      validation.outcome === 'STRUCTURALLY INVALID'
        ? 'Imported world is STRUCTURALLY INVALID and requires repair before applying.'
        : null,
  };
}
