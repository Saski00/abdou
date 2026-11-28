import * as THREE from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { EmployeeProfession, EmployeeStatus } from '../../game/types';
import { tProfession } from '../../i18n';
import { damp } from './characterGeometryKit';
import { HumanAnimState, createNameTagTexture } from './staffModel';

export const SAM_MIKAELA_GLB_URL =
  '/src/assets/models/transformers_the_game_sam_and_mikaela.glb';

export type SamMikaelaCharacterId = 'sam' | 'mikaela';

interface CachedCharacterBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
  centerX: number;
  centerZ: number;
  height: number;
  meshCount: number;
  vertexCount: number;
  triangleCount: number;
  materialGroups: string[];
}

interface BoneSlot {
  bone: THREE.Bone;
  restQ: THREE.Quaternion;
  bindWorldQ: THREE.Quaternion;
  bindWorldQInv: THREE.Quaternion;
}

export interface ResolvedHumanoidBones {
  hips: BoneSlot;
  hipsRestPos: THREE.Vector3;
  spine: BoneSlot | null;
  chest: BoneSlot | null;
  neck: BoneSlot | null;
  head: BoneSlot | null;
  upperArmL: BoneSlot | null;
  forearmL: BoneSlot | null;
  handL: BoneSlot | null;
  upperArmR: BoneSlot | null;
  forearmR: BoneSlot | null;
  handR: BoneSlot | null;
  thighL: BoneSlot | null;
  shinL: BoneSlot | null;
  footL: BoneSlot | null;
  thighR: BoneSlot | null;
  shinR: BoneSlot | null;
  footR: BoneSlot | null;
  gripFingersProx: BoneSlot[];
  gripFingersMid: BoneSlot[];
  gripThumb: BoneSlot[];
  leftFingersProx: BoneSlot[];
  leftFingersMid: BoneSlot[];
  leftThumb: BoneSlot[];
  allBonesCount: number;
}

const CHARACTER_CONFIGS: Record<
  SamMikaelaCharacterId,
  {
    keepPrefix: string;
    removePrefix: string;
    heightMeters: number;
    labelY: number;
    armAdduction: number;
    thighAdduction: number;
    defaultIdlePhase: number;
  }
> = {
  sam: {
    keepPrefix: 'SAM_',
    removePrefix: 'MIKAELA_',
    heightMeters: 1.77,
    labelY: 2.2,
    armAdduction: 0.62,
    thighAdduction: 0.07,
    defaultIdlePhase: 0.6,
  },
  mikaela: {
    keepPrefix: 'MIKAELA_',
    removePrefix: 'SAM_',
    heightMeters: 1.71,
    labelY: 2.16,
    armAdduction: 0.52,
    thighAdduction: 0.06,
    defaultIdlePhase: 1.7,
  },
};

export interface SamMikaelaNpcRig {
  characterId: SamMikaelaCharacterId;
  armAdduction: number;
  thighAdduction: number;
  root: THREE.Group;
  facingPivot: THREE.Group;
  modelHolder: THREE.Group;
  meshes: THREE.SkinnedMesh[];
  bones: ResolvedHumanoidBones;
  materials: THREE.MeshStandardMaterial[];
  batonMesh: THREE.Mesh;
  batonMat: THREE.MeshStandardMaterial;
  batonGeo: THREE.BufferGeometry;
  shadowDisc: THREE.Mesh;
  shadowMat: THREE.MeshBasicMaterial;
  labelSprite: THREE.Sprite | null;
  labelMat: THREE.SpriteMaterial | null;
  labelTex: THREE.CanvasTexture | null;
  currentState: HumanAnimState;
  idlePhase: number;
  smoothedSpeed: number;
  smoothedYawRate: number;
  curHitFlash: number;
  curHipDrop: number;
  curBodyRx: number;
  curBodyRz: number;
  curSpineRx: number;
  curSpineRy: number;
  curHeadRx: number;
  curHeadRy: number;
  curHeadRz: number;
  curLegLRx: number;
  curLegRRx: number;
  curKneeLRx: number;
  curKneeRRx: number;
  curArmLRx: number;
  curArmLRz: number;
  curForeLRx: number;
  curArmRRx: number;
  curArmRRz: number;
  curForeRRx: number;
  dispose: () => void;
}

// Pre-allocated scratch math objects (zero allocations in frame loop)
const _vBonePos = new THREE.Vector3();
const _vPelvisPos = new THREE.Vector3();
const _vVert = new THREE.Vector3();
const _qDelta = new THREE.Quaternion();
const _qLocal = new THREE.Quaternion();
const _euler = new THREE.Euler();

const _cachedBounds = new Map<SamMikaelaCharacterId, CachedCharacterBounds>();

function applyBoneDeltaYXZ(
  slot: BoneSlot | null,
  rx: number,
  ry: number,
  rz: number
): void {
  if (!slot) return;
  _euler.set(rx, ry, rz, 'YXZ');
  _qDelta.setFromEuler(_euler);
  _qLocal.copy(slot.bindWorldQInv).multiply(_qDelta).multiply(slot.bindWorldQ);
  slot.bone.quaternion.copy(slot.restQ).multiply(_qLocal);
}

function applyBoneDeltaXZY(
  slot: BoneSlot | null,
  rx: number,
  ry: number,
  rz: number
): void {
  if (!slot) return;
  _euler.set(rx, ry, rz, 'XZY');
  _qDelta.setFromEuler(_euler);
  _qLocal.copy(slot.bindWorldQInv).multiply(_qDelta).multiply(slot.bindWorldQ);
  slot.bone.quaternion.copy(slot.restQ).multiply(_qLocal);
}

function makeBoneSlot(bone: THREE.Bone): BoneSlot {
  const bindWorldQ = bone.getWorldQuaternion(new THREE.Quaternion());
  return {
    bone,
    restQ: bone.quaternion.clone(),
    bindWorldQ,
    bindWorldQInv: bindWorldQ.clone().invert(),
  };
}

function resolveCharacterBones(
  characterRoot: THREE.Object3D,
  facingPivot: THREE.Group
): ResolvedHumanoidBones | null {
  facingPivot.updateMatrixWorld(true);

  const allBones: THREE.Bone[] = [];
  characterRoot.traverse((obj) => {
    if ((obj as THREE.Bone).isBone) {
      allBones.push(obj as THREE.Bone);
    }
  });

  const findByPrefix = (prefix: string): THREE.Bone | null =>
    allBones.find((b) => b.name.startsWith(prefix)) ?? null;

  const findAllByRegex = (re: RegExp): THREE.Bone[] =>
    allBones.filter((b) => re.test(b.name));

  const hipsBone =
    findByPrefix('pedestrian') ??
    allBones.find((b) => !(b.parent as THREE.Bone)?.isBone) ??
    allBones[0] ??
    null;

  if (!hipsBone) return null;

  hipsBone.getWorldPosition(_vPelvisPos);

  const pickLeftRight = (
    candidates: THREE.Bone[]
  ): { left: THREE.Bone | null; right: THREE.Bone | null } => {
    let left: THREE.Bone | null = null;
    let right: THREE.Bone | null = null;
    let minRelX = Infinity;
    let maxRelX = -Infinity;
    for (const b of candidates) {
      b.getWorldPosition(_vBonePos);
      const relX = _vBonePos.x - _vPelvisPos.x;
      if (relX < minRelX) {
        minRelX = relX;
        left = b;
      }
      if (relX > maxRelX) {
        maxRelX = relX;
        right = b;
      }
    }
    if (left === right) right = null;
    return { left, right };
  };

  // Resolve anatomical Left (-X) and Right (+X) spatially in -Z-facing space
  const upperArms = pickLeftRight(findAllByRegex(/^(left|right)Arm_/i));
  const forearms = pickLeftRight(findAllByRegex(/^(left|right)Elbow_/i));
  const hands = pickLeftRight(findAllByRegex(/^(left|right)Hand/i));
  const thighs = pickLeftRight(findAllByRegex(/^(left|right)Leg_/i));
  const shins = pickLeftRight(findAllByRegex(/^(left|right)Knee_/i));
  const feet = pickLeftRight(findAllByRegex(/^(left|right)Foot_/i));

  const spineBone = findByPrefix('spineOne');
  const chestBone = findByPrefix('spineTwo');
  const neckBone = findByPrefix('shoulders');
  const headBone = findByPrefix('Soldier_skeleton_head');

  const slot = (b: THREE.Bone | null): BoneSlot | null => (b ? makeBoneSlot(b) : null);

  const gripFingersProx: BoneSlot[] = [];
  const gripFingersMid: BoneSlot[] = [];
  const gripThumb: BoneSlot[] = [];
  if (hands.right) {
    hands.right.traverse((obj) => {
      if (!(obj as THREE.Bone).isBone || obj === hands.right) return;
      const b = obj as THREE.Bone;
      if (/_Finger_\d+_1_/i.test(b.name)) {
        gripFingersProx.push(makeBoneSlot(b));
      } else if (/_Finger_\d+_[23]_/i.test(b.name)) {
        gripFingersMid.push(makeBoneSlot(b));
      } else if (/_Thumb_[12]_/i.test(b.name)) {
        gripThumb.push(makeBoneSlot(b));
      }
    });
  }

  const leftFingersProx: BoneSlot[] = [];
  const leftFingersMid: BoneSlot[] = [];
  const leftThumb: BoneSlot[] = [];
  if (hands.left) {
    hands.left.traverse((obj) => {
      if (!(obj as THREE.Bone).isBone || obj === hands.left) return;
      const b = obj as THREE.Bone;
      if (/_Finger_\d+_1_/i.test(b.name)) {
        leftFingersProx.push(makeBoneSlot(b));
      } else if (/_Finger_\d+_[23]_/i.test(b.name)) {
        leftFingersMid.push(makeBoneSlot(b));
      } else if (/_Thumb_[12]_/i.test(b.name)) {
        leftThumb.push(makeBoneSlot(b));
      }
    });
  }

  return {
    hips: makeBoneSlot(hipsBone),
    hipsRestPos: hipsBone.position.clone(),
    spine: slot(spineBone),
    chest: slot(chestBone),
    neck: slot(neckBone),
    head: slot(headBone),
    upperArmL: slot(upperArms.left),
    forearmL: slot(forearms.left),
    handL: slot(hands.left),
    upperArmR: slot(upperArms.right),
    forearmR: slot(forearms.right),
    handR: slot(hands.right),
    thighL: slot(thighs.left),
    shinL: slot(shins.left),
    footL: slot(feet.left),
    thighR: slot(thighs.right),
    shinR: slot(shins.right),
    footR: slot(feet.right),
    gripFingersProx,
    gripFingersMid,
    gripThumb,
    leftFingersProx,
    leftFingersMid,
    leftThumb,
    allBonesCount: allBones.length,
  };
}

function computeSkinnedCharacterBounds(
  characterRoot: THREE.Object3D,
  meshes: THREE.SkinnedMesh[],
  facingPivot: THREE.Group,
  characterId: SamMikaelaCharacterId
): CachedCharacterBounds {
  const existing = _cachedBounds.get(characterId);
  if (existing) return existing;

  facingPivot.updateMatrixWorld(true);

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let vertexCount = 0;
  let triangleCount = 0;
  const materialGroups: string[] = [];

  for (const mesh of meshes) {
    const pos = mesh.geometry.attributes.position;
    if (!pos) continue;
    vertexCount += pos.count;
    triangleCount += mesh.geometry.index
      ? mesh.geometry.index.count / 3
      : pos.count / 3;

    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of mats) {
      if (m?.name && !materialGroups.includes(m.name)) {
        materialGroups.push(m.name);
      }
    }

    for (let i = 0; i < pos.count; i++) {
      _vVert.fromBufferAttribute(pos, i);
      mesh.applyBoneTransform(i, _vVert);
      _vVert.applyMatrix4(mesh.matrixWorld);
      if (_vVert.x < minX) minX = _vVert.x;
      if (_vVert.x > maxX) maxX = _vVert.x;
      if (_vVert.y < minY) minY = _vVert.y;
      if (_vVert.y > maxY) maxY = _vVert.y;
      if (_vVert.z < minZ) minZ = _vVert.z;
      if (_vVert.z > maxZ) maxZ = _vVert.z;
    }
  }

  if (!Number.isFinite(minY)) {
    characterRoot.updateMatrixWorld(true);
    const fallbackBox = new THREE.Box3().setFromObject(characterRoot);
    minX = fallbackBox.min.x;
    maxX = fallbackBox.max.x;
    minY = fallbackBox.min.y;
    maxY = fallbackBox.max.y;
    minZ = fallbackBox.min.z;
    maxZ = fallbackBox.max.z;
  }

  const computed: CachedCharacterBounds = {
    minX,
    maxX,
    minY,
    maxY,
    minZ,
    maxZ,
    centerX: (minX + maxX) * 0.5,
    centerZ: (minZ + maxZ) * 0.5,
    height: Math.max(0.1, maxY - minY),
    meshCount: meshes.length,
    vertexCount,
    triangleCount: Math.round(triangleCount),
    materialGroups,
  };
  _cachedBounds.set(characterId, computed);
  return computed;
}

function extractSeparatedCharacter(
  rawScene: THREE.Object3D,
  characterId: SamMikaelaCharacterId,
  facingPivot: THREE.Group,
  targetHeightMeters: number
): {
  modelHolder: THREE.Group;
  meshes: THREE.SkinnedMesh[];
  materials: THREE.MeshStandardMaterial[];
  bones: ResolvedHumanoidBones;
  bounds: CachedCharacterBounds;
  uniformScale: number;
} | null {
  const clonedScene = SkeletonUtils.clone(rawScene) as THREE.Group;
  const { keepPrefix, removePrefix } = CHARACTER_CONFIGS[characterId];

  let keptNode: THREE.Object3D | null = null;
  const toRemove: THREE.Object3D[] = [];

  clonedScene.traverse((child) => {
    if (child.name.startsWith(removePrefix)) {
      toRemove.push(child);
    } else if (!keptNode && child.name.startsWith(keepPrefix)) {
      keptNode = child;
    }
  });

  for (const node of toRemove) {
    node.parent?.remove(node);
  }

  if (!keptNode) return null;

  const meshes: THREE.SkinnedMesh[] = [];
  const clonedMaterialSet = new Map<THREE.Material, THREE.MeshStandardMaterial>();

  clonedScene.traverse((child) => {
    const mesh = child as THREE.SkinnedMesh;
    if (!(mesh as THREE.Mesh).isMesh) return;

    mesh.frustumCulled = false;
    mesh.castShadow = true;
    mesh.receiveShadow = true;

    const remapMat = (src: THREE.Material): THREE.MeshStandardMaterial => {
      const existing = clonedMaterialSet.get(src);
      if (existing) return existing;

      const std = src.clone() as THREE.MeshStandardMaterial;
      if (std.map) {
        std.map.colorSpace = THREE.SRGBColorSpace;
        std.map.anisotropy = 4;
      }
      // GLB exports cutout hair/cloth textures with alphaMode: "BLEND"; convert to crisp alphaTest cutout
      if (std.transparent) {
        std.transparent = false;
        std.alphaTest = 0.45;
        std.depthWrite = true;
        std.side = THREE.DoubleSide;
      }
      std.roughness = Math.max(0.72, std.roughness ?? 0.8);
      std.metalness = Math.min(0.12, std.metalness ?? 0.1);
      std.envMapIntensity = 0.42;
      std.needsUpdate = true;

      clonedMaterialSet.set(src, std);
      return std;
    };

    if (Array.isArray(mesh.material)) {
      mesh.material = mesh.material.map(remapMat);
    } else if (mesh.material) {
      mesh.material = remapMat(mesh.material);
    }

    if (mesh.isSkinnedMesh) {
      meshes.push(mesh);
    }
  });

  if (meshes.length === 0) return null;

  const modelHolder = new THREE.Group();
  // Rotate PI around Y so GLB +Z character forward aligns to Three.js -Z forward
  modelHolder.rotation.y = Math.PI;
  modelHolder.add(clonedScene);
  facingPivot.add(modelHolder);

  const bounds = computeSkinnedCharacterBounds(
    keptNode,
    meshes,
    facingPivot,
    characterId
  );

  const uniformScale = targetHeightMeters / bounds.height;
  modelHolder.scale.setScalar(uniformScale);
  modelHolder.position.set(
    -bounds.centerX * uniformScale,
    -bounds.minY * uniformScale,
    -bounds.centerZ * uniformScale
  );

  const bones = resolveCharacterBones(keptNode, facingPivot);
  if (!bones) return null;

  return {
    modelHolder,
    meshes,
    materials: Array.from(clonedMaterialSet.values()),
    bones,
    bounds,
    uniformScale,
  };
}

/**
 * Aligns an attachment group inside `handR` so its origin sits cleanly in the palm
 * and its rest axes match facingPivot space (+X Right, +Y Up, -Z Forward).
 */
function createPalmAnchorOnHand(
  handSlot: BoneSlot | null,
  forearmSlot: BoneSlot | null,
  facingPivot: THREE.Group,
  modelScale: number
): THREE.Group {
  const anchor = new THREE.Group();
  if (!handSlot) {
    facingPivot.add(anchor);
    return anchor;
  }

  facingPivot.updateMatrixWorld(true);
  const handWorldQ = handSlot.bone.getWorldQuaternion(new THREE.Quaternion());
  const handWorldQInv = handWorldQ.clone().invert();

  const handPos = handSlot.bone.getWorldPosition(new THREE.Vector3());
  const offsetWorld = new THREE.Vector3(0.008, -0.036, -0.012);
  if (forearmSlot) {
    const elbowPos = forearmSlot.bone.getWorldPosition(new THREE.Vector3());
    const dir = handPos.clone().sub(elbowPos);
    if (dir.lengthSq() > 0.0001) {
      dir.normalize();
      offsetWorld.copy(dir).multiplyScalar(0.042);
      offsetWorld.x -= 0.014;
      offsetWorld.y -= 0.006;
    }
  }

  const localPos = offsetWorld
    .divideScalar(Math.max(0.01, modelScale))
    .applyQuaternion(handWorldQInv);
  anchor.position.copy(localPos);
  anchor.quaternion.copy(handWorldQInv);
  anchor.scale.setScalar(1 / Math.max(0.01, modelScale));
  handSlot.bone.add(anchor);
  return anchor;
}

function applyRelaxedHandCurl(
  bones: ResolvedHumanoidBones,
  side: 'left' | 'right',
  strength = 0.42
): void {
  const prox = side === 'left' ? bones.leftFingersProx : bones.gripFingersProx;
  const mid = side === 'left' ? bones.leftFingersMid : bones.gripFingersMid;
  const thumb = side === 'left' ? bones.leftThumb : bones.gripThumb;
  const sign = side === 'left' ? 1 : -1;
  for (const f of prox) {
    applyBoneDeltaYXZ(f, 0, 0, sign * strength * 0.9);
  }
  for (const f of mid) {
    applyBoneDeltaYXZ(f, 0, 0, sign * strength * 0.85);
  }
  for (const t of thumb) {
    applyBoneDeltaYXZ(t, 0.16, sign * 0.12, sign * strength * 0.45);
  }
}

export function createSamMikaelaNpcRig(
  rawScene: THREE.Object3D,
  characterId: SamMikaelaCharacterId,
  options: {
    kind: 'survivor' | 'employee';
    profession?: EmployeeProfession;
    name: string;
    subtitle: string;
  }
): SamMikaelaNpcRig | null {
  const cfg = CHARACTER_CONFIGS[characterId];
  const root = new THREE.Group();
  root.name = `npc.${characterId}`;

  const shadowGeo = new THREE.CircleGeometry(0.4, 18);
  shadowGeo.rotateX(-Math.PI * 0.5);
  const shadowMat = new THREE.MeshBasicMaterial({
    color: 0x05070a,
    transparent: true,
    opacity: 0.36,
    depthWrite: false,
  });
  const shadowDisc = new THREE.Mesh(shadowGeo, shadowMat);
  shadowDisc.position.y = 0.024;
  root.add(shadowDisc);

  const facingPivot = new THREE.Group();
  root.add(facingPivot);

  const extracted = extractSeparatedCharacter(
    rawScene,
    characterId,
    facingPivot,
    cfg.heightMeters
  );
  if (!extracted) {
    shadowGeo.dispose();
    shadowMat.dispose();
    return null;
  }

  const { modelHolder, meshes, materials, bones, uniformScale } = extracted;

  // Apply natural resting arm/leg adduction and relaxed fingers immediately on spawn
  applyBoneDeltaYXZ(bones.thighL, 0.03, 0, cfg.thighAdduction);
  applyBoneDeltaYXZ(bones.thighR, -0.03, 0, -cfg.thighAdduction);
  applyBoneDeltaXZY(bones.upperArmL, 0.06, 0, cfg.armAdduction - 0.02);
  applyBoneDeltaXZY(bones.upperArmR, 0.08, 0, -cfg.armAdduction + 0.02);
  applyBoneDeltaYXZ(bones.forearmL, 0.16, 0, 0);
  applyBoneDeltaYXZ(bones.forearmR, 0.16, 0, 0);
  applyRelaxedHandCurl(bones, 'left', 0.42);
  applyRelaxedHandCurl(bones, 'right', options.profession === 'guard' ? 0.82 : 0.42);

  // Guard tactical baton gripped cleanly inside right hand when assigned guard duty
  const batonGeo = new THREE.CylinderGeometry(0.017, 0.02, 0.48, 8);
  batonGeo.rotateX(Math.PI * 0.5);
  batonGeo.translate(0, 0, -0.18);
  const batonMat = new THREE.MeshStandardMaterial({
    color: 0x2a313b,
    roughness: 0.44,
    metalness: 0.68,
  });
  const batonMesh = new THREE.Mesh(batonGeo, batonMat);
  batonMesh.visible = options.profession === 'guard';
  const palmAnchor = createPalmAnchorOnHand(
    bones.handR,
    bones.forearmR,
    facingPivot,
    uniformScale
  );
  palmAnchor.add(batonMesh);

  const accentColor =
    options.kind === 'survivor'
      ? '#8596a8'
      : options.profession === 'guard'
        ? '#7d8ea3'
        : options.profession === 'shopkeeper'
          ? '#a18862'
          : options.profession === 'storage_worker'
            ? '#6b8580'
            : '#7c8a68';

  const labelTex = createNameTagTexture(options.name, options.subtitle, accentColor);
  let labelMat: THREE.SpriteMaterial | null = null;
  let labelSprite: THREE.Sprite | null = null;
  if (labelTex) {
    labelMat = new THREE.SpriteMaterial({
      map: labelTex,
      transparent: true,
      depthWrite: false,
    });
    labelSprite = new THREE.Sprite(labelMat);
    labelSprite.position.set(0, cfg.labelY, 0);
    labelSprite.scale.set(1.04, 0.28, 1);
    labelSprite.visible = false;
    root.add(labelSprite);
  }

  return {
    characterId,
    armAdduction: cfg.armAdduction,
    thighAdduction: cfg.thighAdduction,
    root,
    facingPivot,
    modelHolder,
    meshes,
    bones,
    materials,
    batonMesh,
    batonMat,
    batonGeo,
    shadowDisc,
    shadowMat,
    labelSprite,
    labelMat,
    labelTex,
    currentState: 'idle',
    idlePhase: cfg.defaultIdlePhase,
    smoothedSpeed: 0,
    smoothedYawRate: 0,
    curHitFlash: 0,
    curHipDrop: 0,
    curBodyRx: 0,
    curBodyRz: 0,
    curSpineRx: 0,
    curSpineRy: 0,
    curHeadRx: 0,
    curHeadRy: 0,
    curHeadRz: 0,
    curLegLRx: 0.03,
    curLegRRx: -0.03,
    curKneeLRx: -0.05,
    curKneeRRx: -0.05,
    curArmLRx: 0.06,
    curArmLRz: -0.02,
    curForeLRx: 0.14,
    curArmRRx: 0.08,
    curArmRRz: 0.02,
    curForeRRx: 0.16,
    dispose: () => {
      shadowGeo.dispose();
      shadowMat.dispose();
      batonGeo.dispose();
      batonMat.dispose();
      labelMat?.dispose();
      labelTex?.dispose();
      for (const m of materials) {
        m.dispose();
      }
    },
  };
}

export function updateSamMikaelaNpcNameTag(
  rig: SamMikaelaNpcRig,
  title: string,
  subtitle: string,
  accentColor: string
): void {
  if (rig.labelMat && rig.labelTex) {
    const nextTex = createNameTagTexture(title, subtitle, accentColor);
    if (!nextTex) return;
    rig.labelTex.dispose();
    rig.labelTex = nextTex;
    rig.labelMat.map = nextTex;
    rig.labelMat.needsUpdate = true;
  }
}

export function updateSamMikaelaNpcProfessionVisuals(
  rig: SamMikaelaNpcRig,
  name: string,
  profession: EmployeeProfession
): void {
  const profT = tProfession(profession);
  rig.batonMesh.visible = profession === 'guard';
  applyRelaxedHandCurl(rig.bones, 'right', profession === 'guard' ? 0.82 : 0.42);

  const accentColor =
    profession === 'guard'
      ? '#7d8ea3'
      : profession === 'shopkeeper'
        ? '#a18862'
        : profession === 'storage_worker'
          ? '#6b8580'
          : '#7c8a68';

  updateSamMikaelaNpcNameTag(rig, name, profT.shortLabel, accentColor);
}

/**
 * Character-space sign convention (+X Right, +Y Up, -Z Forward):
 *  - Hanging limbs (-Y: Thigh, Shin, UpperArm, Forearm):
 *    +rx swings FORWARD (-Z); -rx swings BACKWARD (+Z).
 *    Knee bend backward = -rx on shin; Elbow bend forward = +rx on forearm.
 *    Outward abduction: Left (-X) = -rz; Right (+X) = +rz.
 *  - Upright torso/head (+Y: Spine, Chest, Neck, Head):
 *    -rx leans FORWARD (-Z); +rx leans BACKWARD (+Z).
 */
export function updateSamMikaelaNpcRig(
  rig: SamMikaelaNpcRig,
  options: {
    status: EmployeeStatus | 'survivor';
    walkCycle: number;
    isMoving: boolean;
    swingTimer?: number;
    swingMaxTimer?: number;
    hitFlashTimer?: number;
    actualSpeed?: number;
    yawRate?: number;
    isTalking?: boolean;
    isRecovering?: boolean;
    distSq?: number;
    dt?: number;
  }
): void {
  const {
    status,
    walkCycle,
    isMoving,
    swingTimer = 0,
    swingMaxTimer = 0.3,
    hitFlashTimer = 0,
    actualSpeed,
    yawRate = 0,
    isTalking = false,
    isRecovering = false,
    distSq = 0,
    dt = 0.016,
  } = options;

  const flashTarget = hitFlashTimer > 0 ? 1 : 0;
  rig.curHitFlash = damp(rig.curHitFlash, flashTarget, 18, dt);
  const emissiveR = rig.curHitFlash > 0.02 ? rig.curHitFlash * 0.28 : 0;
  for (const mat of rig.materials) {
    mat.emissive.setRGB(emissiveR, 0, 0);
  }

  const isFarLod = distSq > 30 * 30;
  const rawSpeed = actualSpeed ?? (isMoving ? (status === 'engaging' ? 2.8 : 2.0) : 0);
  rig.smoothedSpeed = damp(rig.smoothedSpeed, rawSpeed, 12, dt);
  rig.smoothedYawRate = damp(rig.smoothedYawRate, yawRate, 10, dt);
  rig.idlePhase += dt * (status === 'engaging' ? 2.4 : 1.55);

  let animState: HumanAnimState = 'idle';
  if (swingTimer > 0) {
    animState = 'attack';
  } else if (hitFlashTimer > 0.02) {
    animState = 'hit_reaction';
  } else if (status === 'unpaid') {
    animState = 'unpaid';
  } else if (isRecovering) {
    animState = 'recovering';
  } else if (status === 'survivor') {
    animState = isTalking ? 'talking' : 'idle';
  } else if (rig.smoothedSpeed > 0.14 || isMoving) {
    animState =
      status === 'engaging' || rig.smoothedSpeed > 2.45
        ? 'run'
        : status === 'patrolling'
          ? 'patrolling'
          : 'walk';
  } else if (status === 'engaging') {
    animState = 'engaging';
  } else if (status === 'patrolling') {
    animState = 'patrolling';
  } else if (status === 'working') {
    animState = 'working';
  }
  rig.currentState = animState;

  const ph = rig.idlePhase;
  const turnLean = Math.max(-0.18, Math.min(0.18, rig.smoothedYawRate * 0.065));
  const turnHead = Math.max(-0.3, Math.min(0.3, rig.smoothedYawRate * 0.1));
  const hasBaton = rig.batonMesh.visible;

  let tHipDrop = 0;
  let tBodyRx = -0.01;
  let tBodyRz = 0;
  let tSpineRx = -0.02;
  let tSpineRy = 0;
  let tHeadRx = 0;
  let tHeadRy = 0;
  let tHeadRz = 0;
  let tLegLx = 0.03;
  let tLegRx = -0.03;
  let tKneeLx = -0.05;
  let tKneeRx = -0.05;
  let tArmLx = 0.06;
  let tArmLz = -0.04;
  let tArmRx = 0.08;
  let tArmRz = 0.04;
  let tForeLx = 0.22;
  let tForeRx = 0.24;
  let blend = 11;

  if (animState === 'attack') {
    const p = 1 - Math.min(1, swingTimer / Math.max(0.1, swingMaxTimer));
    let windup = 0;
    let strike = 0;
    if (p < 0.28) {
      const k = p / 0.28;
      windup = k * k;
    } else if (p < 0.58) {
      const k = (p - 0.28) / 0.3;
      windup = 1 - k;
      strike = 1 - Math.pow(1 - k, 2.2);
    } else {
      const k = (p - 0.58) / 0.42;
      strike = 1 - k * k * (3 - 2 * k);
    }
    tHipDrop = strike * 0.035;
    tBodyRx = -0.02 + windup * 0.08 - strike * 0.14;
    tBodyRz = -windup * 0.05 + strike * 0.08;
    tSpineRx = -0.04 + windup * 0.12 - strike * 0.18;
    tSpineRy = windup * 0.22 - strike * 0.32;
    tHeadRy = -tSpineRy * 0.55;
    tArmRx = 0.45 + windup * 1.35 - strike * 1.25 + 0.5;
    tForeRx = 0.52 + windup * 0.28 - strike * 0.28;
    tArmLx = 0.28 - strike * 0.18;
    tForeLx = 0.52;
    tLegLx = 0.18 + strike * 0.08;
    tLegRx = -0.18 - strike * 0.06;
    tKneeLx = -0.24;
    tKneeRx = -0.18;
    blend = 22;
  } else if (animState === 'hit_reaction') {
    const flinch = Math.min(1, hitFlashTimer / 0.16);
    tHipDrop = flinch * 0.03;
    tBodyRx = 0.14 * flinch;
    tBodyRz = -0.08 * flinch;
    tSpineRx = 0.14 * flinch;
    tSpineRy = -0.2 * flinch;
    tHeadRx = 0.14 * flinch;
    tHeadRy = 0.16 * flinch;
    tArmLx = 0.35 + flinch * 0.2;
    tArmRx = 0.35 + flinch * 0.25;
    tForeLx = 0.65;
    tForeRx = 0.65;
    tLegLx = -0.1 * flinch;
    tLegRx = 0.12 * flinch;
    tKneeLx = -0.18;
    tKneeRx = -0.14;
    blend = 20;
  } else if (animState === 'unpaid') {
    const breath = isFarLod ? 0 : Math.sin(ph * 1.1) * 0.005;
    tHipDrop = -breath;
    tBodyRx = 0.01;
    tBodyRz = Math.sin(ph * 0.5) * 0.025;
    tSpineRx = -0.01;
    tHeadRx = -0.03;
    tHeadRy = Math.sin(ph * 0.75) * 0.18;
    tHeadRz = Math.sin(ph * 0.45) * 0.06;
    tArmLx = 0.42;
    tArmRx = 0.44;
    tArmLz = 0.16;
    tArmRz = -0.16;
    tForeLx = 1.04;
    tForeRx = 1.02;
    tLegLx = 0.05;
    tLegRx = -0.05;
    tKneeLx = -0.08;
    tKneeRx = -0.06;
    blend = 9;
  } else if (animState === 'recovering') {
    const breath = isFarLod ? 0 : Math.sin(ph * 2.1) * 0.01;
    tHipDrop = 0.03 - breath;
    tBodyRx = -0.12;
    tSpineRx = -0.16;
    tHeadRx = 0.08;
    tHeadRy = Math.sin(ph * 0.6) * 0.1;
    tArmLx = 0.45;
    tArmRx = 0.48;
    tForeLx = 0.64;
    tForeRx = 0.66;
    tLegLx = 0.14;
    tLegRx = -0.14;
    tKneeLx = -0.28;
    tKneeRx = -0.24;
    blend = 9;
  } else if (animState === 'talking') {
    const breath = isFarLod ? 0 : Math.sin(ph * 1.2) * 0.006;
    const gesture = isFarLod ? 0 : Math.sin(ph * 1.85);
    tHipDrop = -breath;
    tBodyRx = -0.02;
    tBodyRz = Math.sin(ph * 0.55) * 0.02;
    tSpineRx = -0.03;
    tSpineRy = gesture * 0.05;
    tHeadRx = Math.sin(ph * 2.2) * 0.07;
    tHeadRy = Math.sin(ph * 0.8) * 0.08 + turnHead * 0.5;
    tHeadRz = Math.sin(ph * 1.1) * 0.05;
    tArmLx = 0.16 + Math.max(0, gesture) * 0.14;
    tForeLx = 0.42 + Math.max(0, gesture) * 0.22;
    tArmRx = 0.34 + Math.max(0, -gesture) * 0.22;
    tForeRx = 0.68 + Math.sin(ph * 2.1) * 0.14;
    tLegLx = 0.04;
    tLegRx = -0.04;
    tKneeLx = -0.06;
    tKneeRx = -0.05;
    blend = 10;
  } else if (
    animState === 'walk' ||
    animState === 'run' ||
    (animState === 'patrolling' && isMoving)
  ) {
    const isRun = animState === 'run';
    const speedRatio = Math.min(
      1.2,
      Math.max(0.25, rig.smoothedSpeed / (isRun ? 2.95 : 2.05))
    );
    const s = Math.sin(walkCycle);
    const c = Math.cos(walkCycle);
    const stride = s * (isRun ? 0.62 : 0.46) * Math.min(1.08, speedRatio + 0.15);
    const hipDip = Math.abs(s) * (isRun ? 0.032 : 0.02);

    tHipDrop = hipDip;
    tBodyRx = -(isRun ? 0.09 : 0.03);
    tBodyRz = -(c * (isRun ? 0.038 : 0.024) + turnLean);
    tSpineRx = -(isRun ? 0.09 : 0.035);
    tSpineRy = -s * (isRun ? 0.09 : 0.055) + turnHead * 0.25;

    tLegLx = stride;
    tLegRx = -stride;
    tKneeLx = -Math.max(0.06, -c * (isRun ? 0.72 : 0.56) + 0.12);
    tKneeRx = -Math.max(0.06, c * (isRun ? 0.72 : 0.56) + 0.12);

    tArmLx = -stride * (isRun ? 0.92 : 0.72);
    tForeLx = (isRun ? 0.62 : 0.26) + Math.max(0, -s) * 0.32;
    if (hasBaton && isRun) {
      tArmRx = 0.42 + stride * 0.35;
      tForeRx = 0.66;
    } else {
      tArmRx = stride * (isRun ? 0.92 : 0.72);
      tForeRx = (isRun ? 0.62 : 0.26) + Math.max(0, s) * 0.32;
    }
    tHeadRx = isRun ? 0.04 : 0;
    tHeadRy = Math.sin(walkCycle * 0.4) * 0.07 + turnHead;
    tHeadRz = turnLean * 0.35;
    blend = isRun ? 16 : 13;
  } else {
    const breath = isFarLod ? 0 : Math.sin(ph * 1.2) * 0.007;
    const isWorking = animState === 'working';
    const isGuardReady =
      animState === 'engaging' || (hasBaton && animState === 'patrolling');
    const isSurvivor = status === 'survivor';

    tHipDrop = -breath;
    tBodyRx = isGuardReady ? -0.04 : -0.015;
    tBodyRz = -turnLean * 0.4;
    tSpineRx = isWorking ? -0.055 : isGuardReady ? -0.05 : -0.02;
    tSpineRy = isWorking ? Math.sin(ph * 0.85) * 0.06 : 0;
    tLegLx = isGuardReady ? 0.1 : 0.03;
    tLegRx = isGuardReady ? -0.1 : -0.03;
    tKneeLx = isGuardReady ? -0.12 : -0.05;
    tKneeRx = isGuardReady ? -0.1 : -0.05;
    tArmLx = isGuardReady
      ? 0.22
      : isSurvivor
        ? 0.08 + Math.sin(ph * 0.7) * 0.04
        : 0.06;
    tForeLx = isGuardReady ? 0.46 : 0.24;
    tArmRx = isWorking
      ? 0.3 + Math.sin(ph * 1.6) * 0.12
      : isGuardReady
        ? 0.36
        : 0.08;
    tForeRx = isWorking
      ? 0.58 + Math.cos(ph * 1.6) * 0.08
      : isGuardReady
        ? 0.52
        : 0.26;
    tHeadRy = Math.sin(ph * 0.5) * (isWorking ? 0.18 : 0.14) + turnHead;
    blend = 10;
  }

  const limbBlend = isFarLod ? blend : Math.max(blend, 13);
  rig.curHipDrop = damp(rig.curHipDrop, tHipDrop, blend, dt);
  rig.curBodyRx = damp(rig.curBodyRx, tBodyRx, blend, dt);
  rig.curBodyRz = damp(rig.curBodyRz, tBodyRz, blend, dt);
  rig.curSpineRx = damp(rig.curSpineRx, tSpineRx, blend, dt);
  rig.curSpineRy = damp(rig.curSpineRy, tSpineRy, blend, dt);

  rig.curHeadRx = damp(rig.curHeadRx, tHeadRx, blend, dt);
  rig.curHeadRy = damp(rig.curHeadRy, tHeadRy, blend, dt);
  rig.curHeadRz = damp(rig.curHeadRz, tHeadRz, blend, dt);

  rig.curLegLRx = damp(rig.curLegLRx, tLegLx, limbBlend, dt);
  rig.curLegRRx = damp(rig.curLegRRx, tLegRx, limbBlend, dt);
  rig.curKneeLRx = damp(rig.curKneeLRx, tKneeLx, limbBlend, dt);
  rig.curKneeRRx = damp(rig.curKneeRRx, tKneeRx, limbBlend, dt);

  rig.curArmLRx = damp(rig.curArmLRx, tArmLx, limbBlend, dt);
  rig.curArmLRz = damp(rig.curArmLRz, tArmLz, limbBlend, dt);
  rig.curForeLRx = damp(rig.curForeLRx, tForeLx, limbBlend, dt);

  rig.curArmRRx = damp(rig.curArmRRx, tArmRx, limbBlend, dt);
  rig.curArmRRz = damp(rig.curArmRRz, tArmRz, limbBlend, dt);
  rig.curForeRRx = damp(rig.curForeRRx, tForeRx, limbBlend, dt);

  const b = rig.bones;
  b.hips.bone.position.set(
    b.hipsRestPos.x,
    b.hipsRestPos.y - rig.curHipDrop,
    b.hipsRestPos.z
  );
  applyBoneDeltaYXZ(b.hips, rig.curBodyRx, 0, rig.curBodyRz);
  applyBoneDeltaYXZ(b.spine, rig.curSpineRx * 0.45, rig.curSpineRy * 0.45, 0);
  applyBoneDeltaYXZ(b.chest, rig.curSpineRx * 0.55, rig.curSpineRy * 0.55, 0);
  applyBoneDeltaYXZ(
    b.neck,
    rig.curHeadRx * 0.35,
    rig.curHeadRy * 0.35,
    rig.curHeadRz * 0.35
  );
  applyBoneDeltaYXZ(
    b.head,
    rig.curHeadRx * 0.65,
    rig.curHeadRy * 0.65,
    rig.curHeadRz * 0.65
  );

  applyBoneDeltaYXZ(b.thighL, rig.curLegLRx, 0, rig.thighAdduction);
  applyBoneDeltaYXZ(b.thighR, rig.curLegRRx, 0, -rig.thighAdduction);
  applyBoneDeltaYXZ(b.shinL, rig.curKneeLRx, 0, 0);
  applyBoneDeltaYXZ(b.shinR, rig.curKneeRRx, 0, 0);

  applyBoneDeltaXZY(b.upperArmL, rig.curArmLRx, 0, rig.armAdduction + rig.curArmLRz);
  applyBoneDeltaYXZ(b.forearmL, rig.curForeLRx, 0, 0);

  applyBoneDeltaXZY(b.upperArmR, rig.curArmRRx, 0, -rig.armAdduction + rig.curArmRRz);
  applyBoneDeltaYXZ(b.forearmR, rig.curForeRRx, 0, 0);
}
