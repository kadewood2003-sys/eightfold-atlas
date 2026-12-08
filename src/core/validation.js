/**
 * 3-Tier Validation Engine for Eightfold Atlas V2:
 * - VALID: Structurally usable and consistent.
 * - IMPLAUSIBLE-BUT-ALLOWED: Non-blocking warning; GM may keep or apply safe repair.
 * - STRUCTURALLY INVALID: Broken refs, malformed geometry/transforms, unusable state; blocks commit.
 *
 * Applies identically to generated output, manual edits, and external structured patches.
 */

import {
  BUILDING_CATEGORIES,
  DAYPARTS,
  ENTITY_COLLECTIONS,
  PERSISTENCE,
  REALIZATION,
  ROAD_CLASSES,
  SCHEMA_VERSION,
  VALIDATION_OUTCOME,
  listAllEntities,
} from './schema.js';
import { isValidId } from './ids.js';
import { localToWorld } from './transforms.js';
import { computeTerrainRoute } from '../gen/routePathing.js';

function makeIssue({ severity, code, entityId = null, message, repairAction = null }) {
  return {
    severity, // 'invalid' | 'implausible'
    code,
    entityId,
    message,
    repairAction, // { id, label } | null
  };
}

export function validateWorld(world) {
  const issues = [];

  if (!world || typeof world !== 'object') {
    issues.push(
      makeIssue({
        severity: 'invalid',
        code: 'WORLD_NOT_OBJECT',
        message: 'World root must be a JSON object.',
      })
    );
    return summarizeIssues(issues);
  }

  if (world.meta?.schemaVersion !== SCHEMA_VERSION) {
    issues.push(
      makeIssue({
        severity: 'invalid',
        code: 'INVALID_SCHEMA_VERSION',
        message: `Expected schemaVersion "${SCHEMA_VERSION}", got "${world.meta?.schemaVersion}".`,
      })
    );
  }

  if (!DAYPARTS.includes(world.meta?.activeDaypart)) {
    issues.push(
      makeIssue({
        severity: 'invalid',
        code: 'INVALID_DAYPART',
        message: `activeDaypart must be one of ${DAYPARTS.join(', ')}.`,
      })
    );
  }

  if (
    !world.worldGeo ||
    !(Number(world.worldGeo.width) > 0) ||
    !(Number(world.worldGeo.height) > 0)
  ) {
    issues.push(
      makeIssue({
        severity: 'invalid',
        code: 'INVALID_WORLD_BOUNDS',
        message: 'worldGeo width and height must be positive numbers.',
      })
    );
  }

  // Index all entities and check duplicate / invalid IDs
  const idMap = new Map();
  const allEntries = listAllEntities(world);

  for (const { collectionKey, entity } of allEntries) {
    if (!entity || typeof entity !== 'object') {
      issues.push(
        makeIssue({
          severity: 'invalid',
          code: 'MALFORMED_ENTITY',
          message: `Malformed entry inside ${collectionKey}.`,
        })
      );
      continue;
    }

    if (!isValidId(entity.id)) {
      issues.push(
        makeIssue({
          severity: 'invalid',
          code: 'INVALID_ENTITY_ID',
          entityId: entity.id || null,
          message: `Entity in ${collectionKey} has invalid id "${entity.id}".`,
        })
      );
    } else if (idMap.has(entity.id)) {
      issues.push(
        makeIssue({
          severity: 'invalid',
          code: 'DUPLICATE_ENTITY_ID',
          entityId: entity.id,
          message: `Duplicate entity ID "${entity.id}" found.`,
        })
      );
    } else {
      idMap.set(entity.id, entity);
    }

    if (!Object.values(REALIZATION).includes(entity.realization)) {
      issues.push(
        makeIssue({
          severity: 'invalid',
          code: 'INVALID_REALIZATION',
          entityId: entity.id,
          message: `Invalid realization "${entity.realization}" on "${entity.name}".`,
        })
      );
    }

    if (!Object.values(PERSISTENCE).includes(entity.persistence)) {
      issues.push(
        makeIssue({
          severity: 'invalid',
          code: 'INVALID_PERSISTENCE',
          entityId: entity.id,
          message: `Invalid persistence "${entity.persistence}" on "${entity.name}".`,
        })
      );
    }

    // Transform validation
    const t = entity.transform;
    if (!t || typeof t !== 'object') {
      issues.push(
        makeIssue({
          severity: 'invalid',
          code: 'MISSING_TRANSFORM',
          entityId: entity.id,
          message: `Missing transform on "${entity.name}".`,
        })
      );
    } else {
      if (
        !Number.isFinite(t.x) ||
        !Number.isFinite(t.y) ||
        !Number.isFinite(t.rotation) ||
        !(Number(t.scale) > 0)
      ) {
        issues.push(
          makeIssue({
            severity: 'invalid',
            code: 'MALFORMED_TRANSFORM',
            entityId: entity.id,
            message: `Transform numbers on "${entity.name}" must be finite with scale > 0.`,
          })
        );
      }
      if (
        !t.bounds ||
        !Number.isFinite(t.bounds.width) ||
        !Number.isFinite(t.bounds.height) ||
        t.bounds.width < 0 ||
        t.bounds.height < 0
      ) {
        issues.push(
          makeIssue({
            severity: 'invalid',
            code: 'MALFORMED_BOUNDS',
            entityId: entity.id,
            message: `Transform bounds on "${entity.name}" must have non-negative width/height.`,
          })
        );
      }
    }
  }

  // Second pass: referential integrity, cycles, and domain rules
  for (const { entity } of allEntries) {
    if (!entity?.id) continue;

    // Parent reference & cycle check
    const parentId = entity.transform?.parentId;
    if (parentId != null) {
      if (!idMap.has(parentId)) {
        issues.push(
          makeIssue({
            severity: 'invalid',
            code: 'BROKEN_PARENT_REF',
            entityId: entity.id,
            message: `"${entity.name}" references missing parentId "${parentId}".`,
          })
        );
      } else {
        const seen = new Set([entity.id]);
        let cur = parentId;
        while (cur) {
          if (seen.has(cur)) {
            issues.push(
              makeIssue({
                severity: 'invalid',
                code: 'TRANSFORM_CYCLE',
                entityId: entity.id,
                message: `Transform parent cycle detected involving "${entity.name}".`,
              })
            );
            break;
          }
          seen.add(cur);
          cur = idMap.get(cur)?.transform?.parentId || null;
        }
      }
    }

    if (entity.entityType === 'route') {
      if (!ROAD_CLASSES.includes(entity.roadClass)) {
        issues.push(
          makeIssue({
            severity: 'invalid',
            code: 'INVALID_ROAD_CLASS',
            entityId: entity.id,
            message: `Route "${entity.name}" has unknown roadClass "${entity.roadClass}".`,
          })
        );
      }
      if (entity.fromId && !idMap.has(entity.fromId)) {
        issues.push(
          makeIssue({
            severity: 'invalid',
            code: 'BROKEN_ROUTE_ENDPOINT',
            entityId: entity.id,
            message: `Route "${entity.name}" fromId "${entity.fromId}" does not exist.`,
          })
        );
      }
      if (entity.toId && !idMap.has(entity.toId)) {
        issues.push(
          makeIssue({
            severity: 'invalid',
            code: 'BROKEN_ROUTE_ENDPOINT',
            entityId: entity.id,
            message: `Route "${entity.name}" toId "${entity.toId}" does not exist.`,
          })
        );
      }
      if (entity.fields?.needsReview) {
        issues.push(
          makeIssue({
            severity: 'implausible',
            code: 'ROUTE_NEEDS_REVIEW',
            entityId: entity.id,
            message: `Route "${entity.name}": ${entity.fields.reviewReason || 'Terrain changed along this road.'}`,
            repairAction: { id: 'reroute_around_terrain', label: 'Re-route Around Terrain' },
          })
        );
      }
    }

    if (entity.entityType === 'territory') {
      if (Array.isArray(entity.polygons)) {
        for (const ring of entity.polygons) {
          if (!Array.isArray(ring) || ring.length < 3 || ring.some((p) => !Number.isFinite(p?.x) || !Number.isFinite(p?.y))) {
            issues.push(
              makeIssue({
                severity: 'invalid',
                code: 'MALFORMED_TERRITORY_POLYGON',
                entityId: entity.id,
                message: `Territory "${entity.name}" has a malformed border ring (needs at least 3 valid points).`,
              })
            );
            break;
          }
        }
      }
      if (Array.isArray(entity.borderAttachments)) {
        for (const att of entity.borderAttachments) {
          if (att.status === 'needs_review') {
            issues.push(
              makeIssue({
                severity: 'implausible',
                code: 'BORDER_ATTACHMENT_NEEDS_REVIEW',
                entityId: entity.id,
                message: `Border of "${entity.name}" follows a modified ${att.featureType}; review or reattach.`,
                repairAction: { id: 'mark_border_reviewed', label: 'Confirm Border Attachment' },
              })
            );
          }
        }
      }
    }

    if (entity.entityType === 'site') {
      if (!BUILDING_CATEGORIES.includes(entity.category)) {
        issues.push(
          makeIssue({
            severity: 'invalid',
            code: 'INVALID_SITE_CATEGORY',
            entityId: entity.id,
            message: `Site "${entity.name}" has invalid category "${entity.category}".`,
          })
        );
      }
      // Check multi-level connector alignment plausibility
      if (Array.isArray(entity.floors) && entity.floors.length > 1) {
        const floorById = new Map(entity.floors.map((f) => [f.id, f]));
        for (const floor of entity.floors) {
          for (const conn of floor.connectors || []) {
            if (!conn.targetFloorId || !floorById.has(conn.targetFloorId)) {
              issues.push(
                makeIssue({
                  severity: 'invalid',
                  code: 'BROKEN_FLOOR_CONNECTOR',
                  entityId: entity.id,
                  message: `Floor connector on "${entity.name}" targets missing floor "${conn.targetFloorId}".`,
                })
              );
            } else if (conn.targetX !== undefined && conn.targetY !== undefined) {
              const dist = Math.hypot((conn.x || 0) - conn.targetX, (conn.y || 0) - conn.targetY);
              if (dist > 15 && !conn.hasConnectingPassage) {
                issues.push(
                  makeIssue({
                    severity: 'implausible',
                    code: 'MISALIGNED_STAIR_CONNECTOR',
                    entityId: entity.id,
                    message: `Stair/shaft on "${entity.name}" shifts ${Math.round(dist)} ft between floors without a connecting passage.`,
                    repairAction: { id: 'align_floor_connector', label: 'Align Connector Coordinates' },
                  })
                );
              }
            }
          }
        }
      }
    }

    if (entity.entityType === 'container') {
      if (!entity.searched && Array.isArray(entity.contents) && entity.contents.length > 0) {
        issues.push(
          makeIssue({
            severity: 'implausible',
            code: 'UNSEARCHED_CONTAINER_HAS_CONTENTS',
            entityId: entity.id,
            message: `Unsearched container "${entity.name}" already holds resolved items; deferred containers normally hold potential only.`,
            repairAction: { id: 'mark_container_searched', label: 'Mark Container Searched' },
          })
        );
      }
    }

    if (entity.entityType === 'actor') {
      if (entity.statBlockId && !idMap.has(entity.statBlockId)) {
        issues.push(
          makeIssue({
            severity: 'invalid',
            code: 'BROKEN_STATBLOCK_REF',
            entityId: entity.id,
            message: `Actor "${entity.name}" references missing statBlockId "${entity.statBlockId}".`,
          })
        );
      }
      for (const rel of entity.relationships || []) {
        if (rel.status === 'established' && rel.targetId && !idMap.has(rel.targetId)) {
          issues.push(
            makeIssue({
              severity: 'invalid',
              code: 'BROKEN_RELATIONSHIP_REF',
              entityId: entity.id,
              message: `Actor "${entity.name}" has established relationship to missing target "${rel.targetId}".`,
            })
          );
        }
      }
    }
  }

  // Check overlapping sibling buildings inside the same settlement (implausible, allowed)
  const sitesByParent = new Map();
  for (const site of world.sites || []) {
    const pid = site.transform?.parentId;
    if (!pid) continue;
    if (!sitesByParent.has(pid)) sitesByParent.set(pid, []);
    sitesByParent.get(pid).push(site);
  }
  for (const siblings of sitesByParent.values()) {
    for (let i = 0; i < siblings.length; i += 1) {
      for (let j = i + 1; j < siblings.length; j += 1) {
        const a = siblings[i];
        const b = siblings[j];
        const aw = a.transform?.bounds?.width || 0;
        const ah = a.transform?.bounds?.height || 0;
        const bw = b.transform?.bounds?.width || 0;
        const bh = b.transform?.bounds?.height || 0;
        if (aw > 0 && ah > 0 && bw > 0 && bh > 0) {
          const overlapX = Math.abs(a.transform.x - b.transform.x) < (aw + bw) / 2;
          const overlapY = Math.abs(a.transform.y - b.transform.y) < (ah + bh) / 2;
          if (overlapX && overlapY) {
            issues.push(
              makeIssue({
                severity: 'implausible',
                code: 'OVERLAPPING_FOOTPRINTS',
                entityId: b.id,
                message: `"${b.name}" overlaps sibling footprint "${a.name}".`,
              })
            );
          }
        }
      }
    }
  }

  return summarizeIssues(issues);
}

function summarizeIssues(issues) {
  const invalidCount = issues.filter((i) => i.severity === 'invalid').length;
  const implausibleCount = issues.filter((i) => i.severity === 'implausible').length;
  let outcome = VALIDATION_OUTCOME.VALID;
  if (invalidCount > 0) outcome = VALIDATION_OUTCOME.INVALID;
  else if (implausibleCount > 0) outcome = VALIDATION_OUTCOME.IMPLAUSIBLE;

  return {
    outcome,
    invalidCount,
    implausibleCount,
    issues,
  };
}

/**
 * Apply a known safe repair action to a world copy.
 */
export function applySafeRepair(world, issue) {
  if (!issue?.repairAction || !issue.entityId) return world;
  const next = JSON.parse(JSON.stringify(world));
  const collections = ENTITY_COLLECTIONS.map((c) => c.key);

  let target = null;
  for (const key of collections) {
    const hit = (next[key] || []).find((e) => e.id === issue.entityId);
    if (hit) {
      target = hit;
      break;
    }
  }
  if (!target) return next;

  if (issue.repairAction.id === 'mark_border_reviewed' && Array.isArray(target.borderAttachments)) {
    for (const att of target.borderAttachments) {
      if (att.status === 'needs_review') att.status = 'attached';
    }
  } else if (issue.repairAction.id === 'reroute_around_terrain' && target.entityType === 'route') {
    const startPt = target.fromId
      ? localToWorld(next, target.fromId, 0, 0)
      : target.waypoints?.[0];
    const endPt = target.toId
      ? localToWorld(next, target.toId, 0, 0)
      : target.waypoints?.[target.waypoints.length - 1];
    if (startPt && endPt) {
      const { waypoints, crossings } = computeTerrainRoute(next, startPt, endPt, { allowFerry: true });
      target.waypoints = waypoints;
      target.crossings = crossings;
    }
    if (target.fields) {
      delete target.fields.needsReview;
      delete target.fields.reviewReason;
    }
  } else if (issue.repairAction.id === 'mark_container_searched' && target.entityType === 'container') {
    target.searched = true;
  } else if (issue.repairAction.id === 'align_floor_connector' && Array.isArray(target.floors)) {
    for (const flr of target.floors) {
      for (const conn of flr.connectors || []) {
        if (conn.targetX !== undefined) conn.targetX = conn.x || 0;
        if (conn.targetY !== undefined) conn.targetY = conn.y || 0;
      }
    }
  }
  return next;
}
