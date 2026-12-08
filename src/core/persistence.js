/**
 * Persistence, protection, and Candidate -> Preview -> Save & Keep transaction rules.
 *
 * Laws enforced:
 * - Candidate is a disposable preview; canceling leaves canonical state untouched.
 * - Established content retains stable identity across rerolls/realization/round-trips.
 * - Protected / authored facts are preserved unless explicitly replaced by GM choice.
 */

import { PERSISTENCE, VALIDATION_OUTCOME, findEntityRef } from './schema.js';
import { validateWorld } from './validation.js';

export function cloneWorld(world) {
  return JSON.parse(JSON.stringify(world));
}

function getByPath(obj, pathStr) {
  const parts = String(pathStr).split('.');
  let cur = obj;
  for (const part of parts) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[part];
  }
  return cur;
}

function setByPath(obj, pathStr, value) {
  const parts = String(pathStr).split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const p = parts[i];
    if (cur[p] == null || typeof cur[p] !== 'object') {
      cur[p] = {};
    }
    cur = cur[p];
  }
  cur[parts[parts.length - 1]] = value;
}

/**
 * Mark an entity's specific field paths as protected/authored.
 */
export function protectFields(entity, fieldPaths = []) {
  if (!entity) return entity;
  const set = new Set(Array.isArray(entity.protectedFields) ? entity.protectedFields : []);
  for (const fp of fieldPaths) {
    if (fp) set.add(fp);
  }
  entity.protectedFields = [...set];
  if (entity.protectedFields.length > 0 && entity.persistence !== PERSISTENCE.CANDIDATE) {
    entity.persistence = PERSISTENCE.PROTECTED;
  }
  return entity;
}

/**
 * Apply direct GM edits to an entity in canonical/working world and protect affected fields.
 */
export function applyAuthorEdit(world, entityId, fieldMap, { protect = true } = {}) {
  const next = cloneWorld(world);
  const ref = findEntityRef(next, entityId);
  if (!ref) {
    throw new Error(`Entity "${entityId}" not found.`);
  }
  const updatedPaths = [];
  for (const [pathStr, val] of Object.entries(fieldMap || {})) {
    setByPath(ref.entity, pathStr, val);
    updatedPaths.push(pathStr);
  }
  if (protect && updatedPaths.length > 0) {
    protectFields(ref.entity, updatedPaths);
  }
  return next;
}

/**
 * Merge a regenerated/incoming entity over an existing entity while respecting
 * protectedFields and protected persistence unless allowReplaceProtected is true.
 */
export function mergeEntityRespectingProtection(
  existingEntity,
  incomingEntity,
  { allowReplaceProtected = false } = {}
) {
  const conflicts = [];
  if (!existingEntity) {
    return { entity: JSON.parse(JSON.stringify(incomingEntity)), conflicts };
  }

  const isWholeProtected = existingEntity.persistence === PERSISTENCE.PROTECTED;
  const protectedList = Array.isArray(existingEntity.protectedFields)
    ? existingEntity.protectedFields
    : [];

  if (!allowReplaceProtected && isWholeProtected && protectedList.length === 0) {
    conflicts.push({
      entityId: existingEntity.id,
      entityName: existingEntity.name,
      field: '*',
      reason: 'Entity is Protected / authored and will be preserved.',
    });
    return { entity: JSON.parse(JSON.stringify(existingEntity)), conflicts };
  }

  const merged = JSON.parse(JSON.stringify(incomingEntity));
  merged.id = existingEntity.id; // Identity is strictly preserved

  if (!allowReplaceProtected && protectedList.length > 0) {
    const preservedFields = [];
    for (const fieldPath of protectedList) {
      const oldVal = getByPath(existingEntity, fieldPath);
      const newVal = getByPath(merged, fieldPath);
      if (JSON.stringify(oldVal) !== JSON.stringify(newVal)) {
        conflicts.push({
          entityId: existingEntity.id,
          entityName: existingEntity.name,
          field: fieldPath,
          reason: `Protected field "${fieldPath}" kept authored value.`,
        });
        setByPath(merged, fieldPath, JSON.parse(JSON.stringify(oldVal)));
      }
      preservedFields.push(fieldPath);
    }
    merged.protectedFields = [...new Set(preservedFields)];
    merged.persistence = PERSISTENCE.PROTECTED;
  }

  return { entity: merged, conflicts };
}

/**
 * Create a disposable Candidate preview transaction.
 * Does NOT mutate canonicalWorld.
 */
export function createCandidatePreview(
  canonicalWorld,
  candidateWorld,
  {
    summary = 'Generated preview',
    scope = 'custom',
    conflicts = [],
  } = {}
) {
  const validation = validateWorld(candidateWorld);
  return {
    status: PERSISTENCE.CANDIDATE,
    summary,
    scope,
    conflicts,
    validation,
    canonicalSnapshot: cloneWorld(canonicalWorld),
    candidateWorld: cloneWorld(candidateWorld),
  };
}

/**
 * Commit a Candidate preview via Save & Keep.
 * Blocks if validation is STRUCTURALLY INVALID.
 */
export function commitCandidatePreview(preview) {
  if (!preview || !preview.candidateWorld) {
    throw new Error('No active candidate preview to commit.');
  }
  const validation = validateWorld(preview.candidateWorld);
  if (validation.outcome === VALIDATION_OUTCOME.INVALID) {
    return {
      committed: false,
      validation,
      world: preview.canonicalSnapshot,
      error: 'Cannot Save & Keep: candidate contains STRUCTURALLY INVALID state.',
    };
  }

  const committedWorld = cloneWorld(preview.candidateWorld);
  // Promote any candidate-tagged entities inside the committed world to established
  for (const key of [
    'landmasses',
    'territories',
    'routes',
    'settlements',
    'sites',
    'furnishings',
    'containers',
    'actors',
    'statBlocks',
    'loreNotes',
  ]) {
    if (!Array.isArray(committedWorld[key])) continue;
    for (const item of committedWorld[key]) {
      if (item.persistence === PERSISTENCE.CANDIDATE) {
        item.persistence = PERSISTENCE.ESTABLISHED;
      }
    }
  }

  return {
    committed: true,
    validation,
    world: committedWorld,
    error: null,
  };
}

/**
 * Cancel a Candidate preview and return the untouched canonical snapshot.
 */
export function cancelCandidatePreview(preview) {
  return preview?.canonicalSnapshot ? cloneWorld(preview.canonicalSnapshot) : null;
}
