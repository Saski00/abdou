import * as THREE from 'three';
import { SoundEngine } from '../assets/audio/soundEngine';
import {
  StaffCharacterRig,
  StaffSharedGeometries,
  animateStaffRig,
  buildProceduralStaffModel,
  createStaffSharedGeometries,
  updateStaffRigNameTag,
  updateStaffRigProfessionVisuals,
} from '../assets/models/staffModel';
import {
  SAM_MIKAELA_GLB_URL,
  SamMikaelaCharacterId,
  SamMikaelaNpcRig,
  createSamMikaelaNpcRig,
  updateSamMikaelaNpcNameTag,
  updateSamMikaelaNpcProfessionVisuals,
  updateSamMikaelaNpcRig,
} from '../assets/models/samMikaelaGlbAdapter';
import { ShopEconomySystem } from '../game/economy';
import {
  EmployeeAgent,
  StaffSystem,
  WorldSurvivorEntity,
} from '../game/staffSystem';
import { EmployeeProfession, InventoryState, StaffSnapshot } from '../game/types';
import { getTranslations, tProfession, tSurvivor } from '../i18n';
import { AssetManager } from './AssetManager';
import {
  EmployeeInteractTarget,
  InteractionManager,
  SurvivorInteractTarget,
} from './InteractionManager';
import { BuiltWorld, WorldDoorInteractable } from './WorldBuilder';
import { ZombieManager } from './ZombieManager';

const NPC_GLB_CHARACTER_MAP: Record<string, SamMikaelaCharacterId> = {
  surv_toby: 'sam',
  surv_kira: 'mikaela',
};

interface SurvivorEntityView {
  entity: WorldSurvivorEntity;
  group: THREE.Group;
  rig: StaffCharacterRig | null;
  glbRig: SamMikaelaNpcRig | null;
}

interface EmployeeEntityView {
  agent: EmployeeAgent;
  group: THREE.Group;
  rig: StaffCharacterRig | null;
  glbRig: SamMikaelaNpcRig | null;
}

export class StaffManager {
  public readonly system = new StaffSystem();
  private root = new THREE.Group();
  private sharedGeos: StaffSharedGeometries;
  private survivorViews: SurvivorEntityView[] = [];
  private employeeViews: EmployeeEntityView[] = [];
  private frontDoor: WorldDoorInteractable | null = null;
  private backDoor: WorldDoorInteractable | null = null;
  private lodFrameCount = 0;
  private viewGeneration = 0;

  constructor(
    scene: THREE.Scene,
    private assets: AssetManager,
    private world: BuiltWorld,
    private economy: ShopEconomySystem,
    private interactions: InteractionManager,
    private zombies: ZombieManager,
    private sound: SoundEngine
  ) {
    this.sharedGeos = createStaffSharedGeometries();
    scene.add(this.root);

    for (const item of world.interactables) {
      if (item.kind === 'door') {
        if (item.id === 'door_last_shop_front') this.frontDoor = item;
        if (item.id === 'door_last_shop_back') this.backDoor = item;
      }
    }

    this.reset();
  }

  private clearAllViews(): void {
    this.viewGeneration += 1;
    for (const v of this.survivorViews) {
      this.root.remove(v.group);
      v.rig?.dispose();
      v.glbRig?.dispose();
    }
    this.survivorViews = [];

    for (const v of this.employeeViews) {
      this.root.remove(v.group);
      v.rig?.dispose();
      v.glbRig?.dispose();
    }
    this.employeeViews = [];
  }

  public reset(): void {
    this.clearAllViews();
    this.system.reset(this.world.colliders);
    this.rebuildAllViewsFromSystem();
  }

  public syncAfterLoad(): void {
    this.clearAllViews();
    this.rebuildAllViewsFromSystem();
  }

  private attachGlbSurvivorRig(
    view: SurvivorEntityView,
    characterId: SamMikaelaCharacterId,
    rawScene: THREE.Object3D
  ): void {
    if (view.glbRig) return;
    const t = getTranslations();
    const survName = tSurvivor(view.entity.id)?.name ?? view.entity.name;
    const glbRig = createSamMikaelaNpcRig(rawScene, characterId, {
      kind: 'survivor',
      name: survName,
      subtitle: t.gameMessages.staff.wildSurvivorBadge,
    });
    if (!glbRig) return;
    view.glbRig = glbRig;
    view.group.add(glbRig.root);
  }

  private attachGlbEmployeeRig(
    view: EmployeeEntityView,
    characterId: SamMikaelaCharacterId,
    rawScene: THREE.Object3D
  ): void {
    if (view.glbRig) return;
    const empName = tSurvivor(view.agent.survivorId)?.name ?? view.agent.name;
    const profShort = tProfession(view.agent.profession).shortLabel;
    const glbRig = createSamMikaelaNpcRig(rawScene, characterId, {
      kind: 'employee',
      profession: view.agent.profession,
      name: empName,
      subtitle: profShort,
    });
    if (!glbRig) return;
    view.glbRig = glbRig;
    view.group.add(glbRig.root);
  }

  private rebuildAllViewsFromSystem(): void {
    const t = getTranslations();
    const gen = this.viewGeneration;
    for (const surv of this.system.worldSurvivors) {
      if (surv.recruited) continue;
      const glbCharId = NPC_GLB_CHARACTER_MAP[surv.id];
      if (glbCharId) {
        const group = new THREE.Group();
        group.name = `npc.survivor.${glbCharId}`;
        group.position.set(surv.x, surv.y, surv.z);
        group.rotation.y = surv.yaw;
        this.root.add(group);
        const view: SurvivorEntityView = {
          entity: surv,
          group,
          rig: null,
          glbRig: null,
        };
        this.survivorViews.push(view);

        const cached = this.assets.getCachedAsset(SAM_MIKAELA_GLB_URL);
        if (cached) {
          this.attachGlbSurvivorRig(view, glbCharId, cached.scene);
        } else {
          void this.assets.loadExternalGltfAsset(SAM_MIKAELA_GLB_URL).then((loaded) => {
            if (!loaded || this.viewGeneration !== gen || surv.recruited) return;
            if (!this.survivorViews.includes(view)) return;
            this.attachGlbSurvivorRig(view, glbCharId, loaded.scene);
          });
        }
        continue;
      }

      let rig: StaffCharacterRig | null = null;
      const survName = tSurvivor(surv.id)?.name ?? surv.name;
      const group = this.assets.instantiateAsset(
        'npc.survivor',
        () => {
          const built = buildProceduralStaffModel(this.sharedGeos, {
            variant: surv.variant,
            kind: 'survivor',
            survivorId: surv.id,
            name: survName,
            subtitle: t.gameMessages.staff.wildSurvivorBadge,
          });
          rig = built.rig;
          return built.group;
        },
        true,
        true
      );
      group.position.set(surv.x, surv.y, surv.z);
      group.rotation.y = surv.yaw;
      this.root.add(group);
      this.survivorViews.push({ entity: surv, group, rig, glbRig: null });
    }

    for (const emp of this.system.employees) {
      this.spawnEmployeeView(emp);
    }
  }

  private spawnEmployeeView(agent: EmployeeAgent): void {
    const glbCharId = NPC_GLB_CHARACTER_MAP[agent.survivorId];
    if (glbCharId) {
      const gen = this.viewGeneration;
      const group = new THREE.Group();
      group.name = `npc.employee.${glbCharId}`;
      group.position.set(agent.x, agent.y, agent.z);
      group.rotation.y = agent.yaw;
      this.root.add(group);
      const view: EmployeeEntityView = {
        agent,
        group,
        rig: null,
        glbRig: null,
      };
      this.employeeViews.push(view);

      const cached = this.assets.getCachedAsset(SAM_MIKAELA_GLB_URL);
      if (cached) {
        this.attachGlbEmployeeRig(view, glbCharId, cached.scene);
      } else {
        void this.assets.loadExternalGltfAsset(SAM_MIKAELA_GLB_URL).then((loaded) => {
          if (!loaded || this.viewGeneration !== gen) return;
          if (!this.employeeViews.includes(view)) return;
          this.attachGlbEmployeeRig(view, glbCharId, loaded.scene);
        });
      }
      return;
    }

    const assetKey =
      agent.profession === 'shopkeeper'
        ? 'npc.employee_shopkeeper'
        : agent.profession === 'guard'
          ? 'npc.employee_guard'
          : agent.profession === 'storage_worker'
            ? 'npc.employee_storage'
            : 'npc.employee_collector';

    let rig: StaffCharacterRig | null = null;
    const empName = tSurvivor(agent.survivorId)?.name ?? agent.name;
    const profShort = tProfession(agent.profession).shortLabel;
    const group = this.assets.instantiateAsset(
      assetKey,
      () => {
        const built = buildProceduralStaffModel(this.sharedGeos, {
          variant: agent.variant,
          kind: 'employee',
          profession: agent.profession,
          survivorId: agent.survivorId,
          name: empName,
          subtitle: profShort,
        });
        rig = built.rig;
        return built.group;
      },
      true,
      true
    );
    group.position.set(agent.x, agent.y, agent.z);
    group.rotation.y = agent.yaw;
    this.root.add(group);
    this.employeeViews.push({ agent, group, rig, glbRig: null });
  }

  public refreshLocalization(): void {
    const t = getTranslations();
    for (const v of this.survivorViews) {
      const survName = tSurvivor(v.entity.id)?.name ?? v.entity.name;
      if (v.rig) {
        updateStaffRigNameTag(
          v.rig,
          survName,
          t.gameMessages.staff.wildSurvivorBadge,
          '#8596a8'
        );
      }
      if (v.glbRig) {
        updateSamMikaelaNpcNameTag(
          v.glbRig,
          survName,
          t.gameMessages.staff.wildSurvivorBadge,
          '#8596a8'
        );
      }
    }
    for (const v of this.employeeViews) {
      const empName = tSurvivor(v.agent.survivorId)?.name ?? v.agent.name;
      if (v.rig) {
        updateStaffRigProfessionVisuals(v.rig, empName, v.agent.profession);
      }
      if (v.glbRig) {
        updateSamMikaelaNpcProfessionVisuals(v.glbRig, empName, v.agent.profession);
      }
    }
  }

  public recruitSurvivor(
    survivorId: string,
    profession: EmployeeProfession,
    currentDay: number,
    timeLabel: string,
    inventory: InventoryState
  ): { ok: boolean; nextInventory: InventoryState; message: string } {
    const res = this.system.recruitSurvivor(
      survivorId,
      profession,
      currentDay,
      timeLabel,
      inventory,
      this.economy,
      this.world.colliders
    );
    if (!res.ok || !res.employee) {
      this.sound.playUiClick(360);
      this.interactions.pushToast(res.message, 'warning', 2.6);
      return { ok: false, nextInventory: res.nextInventory, message: res.message };
    }

    // Remove world survivor 3D view cleanly and spawn active employee 3D view
    const idx = this.survivorViews.findIndex((v) => v.entity.id === survivorId);
    if (idx !== -1) {
      const [removed] = this.survivorViews.splice(idx, 1);
      this.root.remove(removed.group);
      removed.rig?.dispose();
      removed.glbRig?.dispose();
    }

    this.spawnEmployeeView(res.employee);
    this.sound.playCashRegister();
    this.interactions.pushToast(res.message, 'resource', 3.0);
    return { ok: true, nextInventory: res.nextInventory, message: res.message };
  }

  public setEmployeeProfession(
    employeeId: string,
    profession: EmployeeProfession,
    timeLabel: string
  ): boolean {
    const res = this.system.setEmployeeProfession(employeeId, profession, this.economy, timeLabel);
    if (!res.ok) {
      this.sound.playUiClick(360);
      this.interactions.pushToast(res.message, 'warning', 2.5);
      return false;
    }

    const view = this.employeeViews.find((v) => v.agent.id === employeeId);
    if (view?.rig) {
      const empName = tSurvivor(view.agent.survivorId)?.name ?? view.agent.name;
      updateStaffRigProfessionVisuals(view.rig, empName, profession);
    }
    if (view?.glbRig) {
      const empName = tSurvivor(view.agent.survivorId)?.name ?? view.agent.name;
      updateSamMikaelaNpcProfessionVisuals(view.glbRig, empName, profession);
    }
    this.sound.playUiClick(560);
    this.interactions.pushToast(res.message, 'world', 2.6);
    return true;
  }

  public dismissEmployee(employeeId: string, timeLabel: string): boolean {
    const res = this.system.dismissEmployee(employeeId, this.economy, timeLabel);
    if (!res.ok) {
      this.sound.playUiClick(360);
      return false;
    }

    const idx = this.employeeViews.findIndex((v) => v.agent.id === employeeId);
    if (idx !== -1) {
      const [removed] = this.employeeViews.splice(idx, 1);
      this.root.remove(removed.group);
      removed.rig?.dispose();
      removed.glbRig?.dispose();
    }

    this.sound.playUiClick(440);
    this.interactions.pushToast(res.message, 'world', 2.6);
    return true;
  }

  public payUnpaidWagesNow(timeLabel: string): void {
    const res = this.system.payUnpaidSalariesNow(this.economy, timeLabel);
    if (res.paidCount > 0) {
      this.sound.playCashRegister();
      this.interactions.pushToast(res.message, res.remainingUnpaid > 0 ? 'warning' : 'resource', 2.8);
    } else {
      this.sound.playUiClick(360);
      this.interactions.pushToast(res.message, res.remainingUnpaid > 0 ? 'warning' : 'world', 2.6);
    }
  }

  public update(
    dt: number,
    timeLabel: string,
    playerX: number,
    playerZ: number
  ): { killedSurgeIds: string[]; stockChanged: boolean; storageChanged: boolean } {
    const frontDoorOpen = this.frontDoor ? this.frontDoor.isOpen : true;
    const backDoorOpen = this.backDoor ? this.backDoor.isOpen : true;

    const stepRes = this.system.step({
      dt,
      timeLabel,
      playerX,
      playerZ,
      frontDoorOpen,
      backDoorOpen,
      zombies: this.zombies.getAgents(),
      economy: this.economy,
      colliders: this.world.colliders,
    });

    if (stepRes.requestOpenFrontDoor && this.frontDoor && !this.frontDoor.isOpen) {
      this.frontDoor.isOpen = true;
      this.frontDoor.collider.active = false;
      this.sound.playDoorToggle(true);
    }
    if (stepRes.requestOpenBackDoor && this.backDoor && !this.backDoor.isOpen) {
      this.backDoor.isOpen = true;
      this.backDoor.collider.active = false;
      this.sound.playDoorToggle(true);
    }

    if (stepRes.stockChanged) {
      this.world.syncShopDisplayStock(this.economy.getShopStock(), this.economy.getShopLevel());
    }

    if (stepRes.zombiesKilledByGuards > 0) {
      this.zombies.zombiesDefeated += stepRes.zombiesKilledByGuards;
      this.sound.playZombieDeath();
    }

    const distToShop = Math.hypot(playerX - -15.5, playerZ - -10.5);
    if (distToShop < 34) {
      if (stepRes.guardSwingCount > 0) {
        this.sound.playMeleeSwing();
      }
      if (stepRes.guardHitCount > 0) {
        this.sound.playMeleeHit();
      }
    }

    for (const notice of stepRes.toastNotices) {
      this.interactions.pushToast(notice.text, notice.tone, 2.8);
    }

    this.lodFrameCount = (this.lodFrameCount + 1) & 0x3fffffff;

    // Update world survivor views
    for (let i = 0; i < this.survivorViews.length; i++) {
      const v = this.survivorViews[i];
      const s = v.entity;
      if (s.recruited) {
        v.group.visible = false;
        continue;
      }
      const dx = playerX - s.x;
      const dz = playerZ - s.z;
      const distSq = dx * dx + dz * dz;
      const dist = Math.sqrt(distSq);
      const prevYaw = s.yaw;
      if (dist < 4.5) {
        const targetYaw = Math.atan2(-dx, -dz);
        let diff = targetYaw - s.yaw;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        s.yaw += diff * Math.min(1, dt * 4.5);
        while (s.yaw > Math.PI) s.yaw -= Math.PI * 2;
        while (s.yaw < -Math.PI) s.yaw += Math.PI * 2;
      }
      let yawDiff = s.yaw - prevYaw;
      while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
      while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
      const instYawRate = dt > 0.001 ? Math.max(-5, Math.min(5, yawDiff / dt)) : 0;
      s.yawRate += (instYawRate - s.yawRate) * Math.min(1, dt * 10);

      v.group.position.set(s.x, s.y, s.z);
      v.group.rotation.y = s.yaw;
      if (v.rig || v.glbRig) {
        const sprite = v.rig?.labelSprite ?? v.glbRig?.labelSprite;
        if (sprite) {
          sprite.visible = dist < 5.5;
        }
        const isFar = distSq > 30 * 30;
        if (isFar && ((this.lodFrameCount + i) & 1) !== 0) {
          continue;
        }
        const opts = {
          status: 'survivor' as const,
          walkCycle: s.animPhase,
          isMoving: false,
          actualSpeed: 0,
          yawRate: s.yawRate,
          isTalking: dist < 4.2,
          distSq,
          dt: isFar ? dt * 2 : dt,
        };
        if (v.rig) animateStaffRig(v.rig, opts);
        if (v.glbRig) updateSamMikaelaNpcRig(v.glbRig, opts);
      }
    }

    // Update hired employee views
    for (let i = 0; i < this.employeeViews.length; i++) {
      const v = this.employeeViews[i];
      const a = v.agent;
      v.group.position.set(a.x, a.y, a.z);
      v.group.rotation.y = a.yaw;
      if (v.rig || v.glbRig) {
        const dx = playerX - a.x;
        const dz = playerZ - a.z;
        const distSq = dx * dx + dz * dz;
        const sprite = v.rig?.labelSprite ?? v.glbRig?.labelSprite;
        if (sprite) {
          sprite.visible = distSq < 5.5 * 5.5;
        }
        const isFar = distSq > 30 * 30 && a.swingTimer <= 0 && a.hitFlashTimer <= 0;
        if (isFar && ((this.lodFrameCount + i) & 1) !== 0) {
          continue;
        }
        const isMoving = a.actualSpeed > 0.14;
        const opts = {
          status: a.status,
          walkCycle: a.walkCycle,
          isMoving,
          swingTimer: a.swingTimer,
          swingMaxTimer: a.swingMaxTimer,
          hitFlashTimer: a.hitFlashTimer,
          actualSpeed: a.actualSpeed,
          yawRate: a.yawRate,
          isRecovering: a.recovering,
          distSq,
          dt: isFar ? dt * 2 : dt,
        };
        if (v.rig) animateStaffRig(v.rig, opts);
        if (v.glbRig) updateSamMikaelaNpcRig(v.glbRig, opts);
      }
    }
    return {
      killedSurgeIds: stepRes.killedSurgeIds,
      stockChanged: stepRes.stockChanged,
      storageChanged: stepRes.storageChanged,
    };
  }

  public getSurvivorInteractTargets(): SurvivorInteractTarget[] {
    const list: SurvivorInteractTarget[] = [];
    for (const s of this.system.worldSurvivors) {
      if (s.recruited) continue;
      list.push({
        kind: 'survivor',
        id: s.id,
        name: tSurvivor(s.id)?.name ?? s.name,
        x: s.x,
        y: s.y,
        z: s.z,
      });
    }
    return list;
  }

  public getEmployeeInteractTargets(): EmployeeInteractTarget[] {
    const statusLabels = getTranslations().gameMessages.staff.statusLabels;
    const list: EmployeeInteractTarget[] = [];
    for (const e of this.system.employees) {
      list.push({
        kind: 'employee',
        id: e.id,
        name: tSurvivor(e.survivorId)?.name ?? e.name,
        professionLabel: tProfession(e.profession).label,
        statusLabel: statusLabels[e.status] ?? e.statusLabel,
        x: e.x,
        y: e.y,
        z: e.z,
      });
    }
    return list;
  }

  public getSnapshot(
    completedMissionIds: ReadonlySet<string> = new Set(),
    endingCompleted = false
  ): StaffSnapshot {
    return this.system.getSnapshot(
      this.economy.getEmployeeCapacity(),
      completedMissionIds,
      endingCompleted
    );
  }

  public dispose(): void {
    this.clearAllViews();
    this.sharedGeos.dispose();
  }
}
