import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { ASSET_REGISTRY, AssetManifestEntry } from '../assets/models/assetRegistry';

export interface CachedGltfAsset {
  scene: THREE.Group;
  animations: THREE.AnimationClip[];
  hasSkinnedMesh: boolean;
}

export class AssetManager {
  private gltfLoader: GLTFLoader;
  private modelCache = new Map<string, CachedGltfAsset>();
  private inFlight = new Map<string, Promise<CachedGltfAsset | null>>();
  private loadErrors = new Map<string, string>();
  private activeLoads = 0;
  private loadQueue: Array<() => void> = [];
  private activeControllers = new Set<AbortController>();
  private disposed = false;

  private static readonly MAX_CONCURRENT_LOADS = 2;
  private static readonly MAX_LOAD_ATTEMPTS = 4;
  private static readonly BASE_RETRY_DELAY_MS = 750;
  private static readonly FETCH_TIMEOUT_MS = 30000;

  constructor() {
    this.gltfLoader = new GLTFLoader();
  }

  /**
   * Instantiates a 3D asset container. Uses the procedural fallback immediately,
   * and if a `gltfUrl` is configured in ASSET_REGISTRY for `assetId`, loads
   * the external GLB/GLTF model and hot-swaps it in seamlessly.
   */
  public instantiateAsset(
    assetId: string,
    fallbackBuilder: () => THREE.Group,
    castShadow = true,
    receiveShadow = true
  ): THREE.Group {
    const container = new THREE.Group();
    container.name = assetId;

    const entry = ASSET_REGISTRY[assetId];
    if (!entry?.gltfUrl) {
      container.add(fallbackBuilder());
      return container;
    }

    const url = entry.gltfUrl;
    const cached = this.modelCache.get(url);
    if (cached) {
      container.add(
        this.prepareClone(
          cached,
          entry.scale ?? 1,
          entry.yOffset ?? 0,
          entry.rotationY ?? 0,
          castShadow,
          receiveShadow
        )
      );
      return container;
    }

    // Mount temporary fallback while external GLB streams in
    const fallback = fallbackBuilder();
    container.add(fallback);

    void this.loadExternalGltfAsset(url).then((loaded) => {
      if (this.disposed || !loaded) return;
      container.remove(fallback);
      container.add(
        this.prepareClone(
          loaded,
          entry.scale ?? 1,
          entry.yOffset ?? 0,
          entry.rotationY ?? 0,
          castShadow,
          receiveShadow
        )
      );
    });

    return container;
  }

  public getCachedAsset(url: string): CachedGltfAsset | null {
    return this.modelCache.get(url) ?? null;
  }

  public getLastLoadError(url: string): string | null {
    return this.loadErrors.get(url) ?? null;
  }

  public clonePreparedAsset(
    url: string,
    entry?: AssetManifestEntry,
    castShadow = true,
    receiveShadow = true
  ): { root: THREE.Group; animations: THREE.AnimationClip[] } | null {
    const cached = this.modelCache.get(url);
    if (!cached) return null;
    const root = this.prepareClone(
      cached,
      entry?.scale ?? 1,
      entry?.yOffset ?? 0,
      entry?.rotationY ?? 0,
      castShadow,
      receiveShadow
    );
    return { root, animations: cached.animations };
  }

  public async loadExternalGltf(url: string): Promise<THREE.Group | null> {
    const asset = await this.loadExternalGltfAsset(url);
    return asset ? asset.scene : null;
  }

  public async loadExternalGltfAsset(url: string): Promise<CachedGltfAsset | null> {
    if (this.disposed) return null;

    const existing = this.modelCache.get(url);
    if (existing) return existing;

    const pending = this.inFlight.get(url);
    if (pending) return pending;

    this.loadErrors.delete(url);

    const promise = this.runQueuedGltfLoad(url).finally(() => {
      this.inFlight.delete(url);
    });

    this.inFlight.set(url, promise);
    return promise;
  }

  private async runQueuedGltfLoad(url: string): Promise<CachedGltfAsset | null> {
    await this.acquireLoadSlot();
    try {
      return await this.fetchAndParseWithRetry(url);
    } finally {
      this.releaseLoadSlot();
    }
  }

  private acquireLoadSlot(): Promise<void> {
    if (this.activeLoads < AssetManager.MAX_CONCURRENT_LOADS) {
      this.activeLoads += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.loadQueue.push(() => {
        this.activeLoads += 1;
        resolve();
      });
    });
  }

  private releaseLoadSlot(): void {
    this.activeLoads = Math.max(0, this.activeLoads - 1);
    const next = this.loadQueue.shift();
    if (next) next();
  }

  private isRetryableStatus(status: number): boolean {
    return status === 408 || status === 429 || status === 502 || status === 503 || status === 504;
  }

  private isRetryableError(err: unknown): boolean {
    if (err instanceof DOMException && err.name === 'AbortError') return true;
    if (err instanceof TypeError) return true;
    const msg = err instanceof Error ? err.message : String(err);
    return /502|503|504|408|429|Failed to fetch|NetworkError|Gateway/i.test(msg);
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private resolveRequestUrl(url: string): string {
    const encoded = url.replace(/ /g, '%20');
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return encoded;
    }
    if (/^[a-z]+:/i.test(encoded)) {
      return encoded;
    }
    if (encoded.startsWith('/')) {
      const base = document.baseURI || window.location.href;
      if (window.location.protocol === 'file:' || base.includes('/android_asset/')) {
        return new URL(encoded.slice(1), base).href;
      }
      return encoded;
    }
    return new URL(encoded, document.baseURI || window.location.href).href;
  }

  private async fetchAndParseWithRetry(url: string): Promise<CachedGltfAsset | null> {
    const requestUrl = this.resolveRequestUrl(url);
    const resourceBasePath = THREE.LoaderUtils.extractUrlBase(requestUrl);
    let lastReason = 'Failed to fetch or parse GLB/GLTF asset';
    let lastError: unknown = null;

    for (let attempt = 0; attempt < AssetManager.MAX_LOAD_ATTEMPTS; attempt++) {
      if (this.disposed) return null;

      const controller = new AbortController();
      this.activeControllers.add(controller);
      const timeoutId = setTimeout(() => controller.abort(), AssetManager.FETCH_TIMEOUT_MS);

      try {
        const res = await fetch(requestUrl, {
          signal: controller.signal,
          cache: attempt > 0 ? 'no-store' : 'default',
        });

        if (!res.ok) {
          const statusMsg = `fetch for "${res.url || requestUrl}" responded with ${res.status}: ${res.statusText || 'HTTP Error'}`;
          lastReason = statusMsg;
          lastError = new Error(statusMsg);
          if (
            this.isRetryableStatus(res.status) &&
            attempt < AssetManager.MAX_LOAD_ATTEMPTS - 1
          ) {
            await this.delay(AssetManager.BASE_RETRY_DELAY_MS * Math.pow(2, attempt));
            continue;
          }
          break;
        }

        const buffer = await res.arrayBuffer();
        const headerText = new TextDecoder().decode(buffer.slice(0, 64)).trimStart().toLowerCase();
        if (headerText.startsWith('<!doctype') || headerText.startsWith('<html')) {
          throw new Error(`Received HTML instead of binary GLB/GLTF for "${requestUrl}"`);
        }

        const asset = await new Promise<CachedGltfAsset>((resolve, reject) => {
          this.gltfLoader.parse(
            buffer,
            resourceBasePath,
            (gltf) => {
              let hasSkinnedMesh = false;
              gltf.scene.traverse((child) => {
                if ((child as THREE.SkinnedMesh).isSkinnedMesh) {
                  hasSkinnedMesh = true;
                }
              });
              resolve({
                scene: gltf.scene,
                animations: gltf.animations ?? [],
                hasSkinnedMesh,
              });
            },
            (parseErr) => {
              reject(parseErr);
            }
          );
        });

        if (this.disposed) return null;
        this.modelCache.set(url, asset);
        this.loadErrors.delete(url);
        return asset;
      } catch (err) {
        if (this.disposed) return null;
        lastError = err;
        lastReason =
          err instanceof Error
            ? err.message
            : typeof err === 'string'
              ? err
              : 'Failed to fetch or parse GLB/GLTF asset';

        if (
          this.isRetryableError(err) &&
          attempt < AssetManager.MAX_LOAD_ATTEMPTS - 1
        ) {
          await this.delay(AssetManager.BASE_RETRY_DELAY_MS * Math.pow(2, attempt));
          continue;
        }
        break;
      } finally {
        clearTimeout(timeoutId);
        this.activeControllers.delete(controller);
      }
    }

    if (!this.disposed) {
      this.loadErrors.set(url, lastReason);
      console.error(`AssetManager: Could not load GLTF "${url}": ${lastReason}`, lastError);
    }
    return null;
  }

  private prepareClone(
    source: CachedGltfAsset,
    scale: number,
    yOffset: number,
    rotationY: number,
    castShadow: boolean,
    receiveShadow: boolean
  ): THREE.Group {
    const clone = source.hasSkinnedMesh
      ? (SkeletonUtils.clone(source.scene) as THREE.Group)
      : source.scene.clone(true);
    clone.scale.setScalar(scale);
    clone.position.y = yOffset;
    clone.rotation.y = rotationY;
    clone.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        child.castShadow = castShadow;
        child.receiveShadow = receiveShadow;
      }
    });
    return clone;
  }

  public dispose(): void {
    this.disposed = true;
    for (const controller of this.activeControllers) {
      controller.abort();
    }
    this.activeControllers.clear();
    while (this.loadQueue.length > 0) {
      const next = this.loadQueue.shift();
      if (next) next();
    }
    this.modelCache.clear();
    this.inFlight.clear();
    this.loadErrors.clear();
  }
}
