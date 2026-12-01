import {
  LitMesh,
  LitMeshMaterialParams,
  LitMeshParameters,
  MediaTexture,
  Mesh,
  Object3D,
  Sampler,
  Vec2,
  Vec3,
  sRGBToLinear,
} from 'gpu-curtains'
import * as tilebelt from '@mapbox/tilebelt'
import { getTileBBoxCenterCoords } from '../utils/map.js'
import { tilesGeometriesCache } from '../caches/tiles-geometries-cache.js'
import TilesManager from '../TilesManager/TilesManager.js'
import { EARTH_RADIUS, EARTH_CIRCUMFERENCE } from '../config/constants.js'
import MapTile from './MapTile.js'
import ElevationTileTexture from '../TileTextures/ElevationTileTexture.js'
import SatelliteTileTexture from '../TileTextures/SatelliteTileTexture.js'
import { TileGeometry } from './TileGeometry.js'
import { globeHelpers } from '../shaders/chunks/globe-helpers.js'
import { elevationHelpers } from '../shaders/chunks/elevation-helpers.js'
import { atmosphericConstants } from '../shaders/chunks/atmospheric-constants.js'
import { calculateAerialPerspective } from '../shaders/chunks/calculate-aerial-perspective.js'
import { getVertexAerialPerspective } from '../shaders/chunks/get-vertex-aerial-perspective.js'
import { applyLightingFeatures, declareLightingFeatures } from '../shaders/chunks/apply-lighting-features.js'
import TerraFirma from '../TerraFirma.js'
import { getSphereEclipseFactor } from '../shaders/chunks/get-sphere-eclipse-factor.js'

export interface TileMeshOptions {
  tilesManager: TilesManager
  mapTile: MapTile
  elevationTile: ElevationTileTexture
  satelliteTile: SatelliteTileTexture
  tile?: tilebelt.Tile
  definition?: number
  parent: Object3D
  visible?: boolean
  onMeshReady?: () => void
}

export default class TileMesh {
  tilesManager: TilesManager
  terraFirma: TerraFirma
  renderer: TilesManager['renderer']
  mapTile: MapTile
  zoom: number
  elevationTile: ElevationTileTexture
  satelliteTile: SatelliteTileTexture
  tile: tilebelt.Tile

  ready: boolean
  readyCallbackRegistered: boolean
  visible: boolean

  tileBBox: number[]
  definition: number
  position: Vec3
  tileCenter: {
    longitude: number
    latitude: number
  }

  parent: Object3D

  elevationTexture: MediaTexture | undefined
  satelliteTexture: MediaTexture | undefined

  mesh: Mesh | undefined

  geometry: TileGeometry | undefined

  onMeshReady: () => void

  constructor({
    tilesManager,
    mapTile,
    tile = [0, 0, 10],
    elevationTile,
    satelliteTile,
    definition = 1,
    parent,
    visible = true,
    onMeshReady = () => {},
  }: TileMeshOptions) {
    this.tilesManager = tilesManager
    this.terraFirma = this.tilesManager.terraFirma
    this.renderer = this.tilesManager.renderer
    this.mapTile = mapTile
    this.zoom = tile[2]
    this.elevationTile = elevationTile
    this.satelliteTile = satelliteTile
    this.tile = tile

    this.ready = false
    this.readyCallbackRegistered = false
    this.visible = visible
    this.onMeshReady = onMeshReady

    this.tileBBox = tilebelt.tileToBBOX(tile)

    this.position = new Vec3()

    this.tileCenter = getTileBBoxCenterCoords(this.tileBBox)

    this.definition = definition
    this.parent = parent

    this.setGeometry()
    this.setTextures()
    this.setElevationTextureTransform()
    this.setMesh()
  }

  setTextures() {
    this.elevationTexture = new MediaTexture(this.renderer, {
      label: `Elevation texture [${this.tile[0]}, ${this.tile[1]}, ${this.tile[2]}]`,
      name: 'elevationTexture',
      // format: 'rgba16float',
      useTransform: true,
      cache: false,
      generateMips: false,
      fromTexture: this.elevationTile.texture,
    })

    this.satelliteTexture = new MediaTexture(this.renderer, {
      label: `Satellite texture [${this.tile[0]}, ${this.tile[1]}, ${this.tile[2]}]`,
      name: 'satelliteTexture',
      useTransform: false,
      cache: false,
      fromTexture: this.satelliteTile.texture,
    })
  }

  setElevationTextureTransform() {
    const [x, y, z] = this.tile
    const [ex, ey, ez] = this.elevationTile.tile

    const zoomDiff = z - ez
    const factor = Math.pow(2, zoomDiff)

    const scale = 1 / factor

    const offsetX = (x - ex * factor) / factor
    const offsetY = (y - ey * factor) / factor

    this.elevationTexture?.scale.set(scale, scale)
    this.elevationTexture?.offset.set(offsetX, offsetY)
  }

  updateElevationTexture() {
    if (this.mesh) {
      this.mesh.uniforms.params.elevationMapEncoding.value =
        this.elevationTile.provider.encoding === 'terrarium' ? 1 : 0
    }

    if (this.elevationTexture && this.elevationTile.texture) {
      this.elevationTexture.copy(this.elevationTile.texture)
    }
  }

  updateSatelliteTexture() {
    if (this.satelliteTexture && this.satelliteTile.texture) {
      this.satelliteTexture.copy(this.satelliteTile.texture)
    }
  }

  setGeometry() {
    this.geometry = tilesGeometriesCache.getGeometry(this.definition)
  }

  getMetersPerPixel(z: number, y: number, tileSize = 256): number {
    // Convert tile Y coordinate to center latitude in radians
    const n = Math.PI - (2 * Math.PI * (y + 0.5)) / Math.pow(2, z)
    const latRad = Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)))

    const resolutionAtEquator = EARTH_CIRCUMFERENCE / (tileSize * Math.pow(2, z))
    return resolutionAtEquator * Math.cos(latRad)
  }

  resetElevationTextureZoomLevel() {
    this.setElevationTextureTransform()
    if (this.mesh) {
      this.mesh.uniforms.tile.metersPerPixel.value = this.getMetersPerPixel(
        this.elevationTile.tile[2],
        this.elevationTile.tile[1],
      )
    }
  }

  static patchTileMeshParams(params: LitMeshParameters): LitMeshParameters {
    if (!params.material) {
      params.material = {
        additionalVaryings: [],
        vertexChunks: {},
        fragmentChunks: {},
      }
    }

    params = {
      ...params,
      material: {
        ...params.material,
        additionalVaryings: [
          ...(params.material.additionalVaryings ?? []),
          {
            name: 'aerialInScattering',
            type: 'vec3f',
          },
          {
            name: 'aerialTransmittance',
            type: 'vec3f',
          },
          {
            name: 'elevationUv',
            type: 'vec2f',
          },
          {
            name: 'elevation',
            type: 'f32',
          },
        ],
        vertexChunks: {
          additionalHead: `
            ${params.material.vertexChunks?.additionalHead ?? ''}

            ${globeHelpers}
            ${elevationHelpers}
            ${atmosphericConstants}
            ${calculateAerialPerspective}
          `,
          preliminaryContribution: `
            ${params.material.vertexChunks?.preliminaryContribution ?? ''}

            // apply heightmap
            let elevationUv = (texturesMatrices.elevationTexture.matrix * vec3(attributes.uv, 1.0)).xy;

            let elevationMap: vec4f = textureSampleLevel(elevationTexture, elevationSampler, elevationUv, 0.0);
            var elevation: f32 = getElevation(elevationMap);

            vsOutput.elevation = elevation;

            position = getGlobePosition(
                attributes.uv,
                max(0.0, elevation), // no sub-sea level elevation
                attributes.skirt
            );

            vsOutput.elevationUv = elevationUv;
            vsOutput.position = getOutputPosition(position);
          `,
          additionalContribution: `
          ${params.material.vertexChunks?.additionalContribution ?? ''}

          let n = exp2(f32(tile.current[2].element));
          let tileU = (f32(tile.current[0].element) + attributes.uv.x) / n;
          let tileV = (f32(tile.current[1].element) + attributes.uv.y) / n;

          let lon = tileU * 2.0 * PI - PI;
          let mercatorLat = atan(sinh(PI * (1.0 - 2.0 * tileV)));
          let lat = mercatorToGlobeLatitude(mercatorLat); // Match getGlobePosition!

          vsOutput.normal = vec3f(
              cos(lat) * sin(lon),
              sin(lat),
              cos(lat) * cos(lon)
          );

          // compute aerial scattering and transmittance
          ${getVertexAerialPerspective}
          `,
        },
        fragmentChunks: {
          additionalHead: `
            ${params.material.fragmentChunks?.additionalHead ?? ''}

            ${elevationHelpers}
            ${getSphereEclipseFactor}

            // Helper: Compute world-space terrain normal from Terrarium DEM texture
            fn getTerrainWorldNormal(
              elevationTexture: texture_2d<f32>,
              elevationSampler: sampler,
              uv: vec2f,
              radialNormal: vec3f,
              metersPerPixel: f32,
              verticalExaggeration: f32
            ) -> vec3f {
              let texSize = vec2f(textureDimensions(elevationTexture));
              let step = 4.0 / texSize;

              // Sample 4 cardinal neighbors (central difference)
              let hL = getElevation(textureSampleLevel(elevationTexture, elevationSampler, uv - vec2f(step.x, 0.0), 0.0));
              let hR = getElevation(textureSampleLevel(elevationTexture, elevationSampler, uv + vec2f(step.x, 0.0), 0.0));
              let hU = getElevation(textureSampleLevel(elevationTexture, elevationSampler, uv - vec2f(0.0, step.y), 0.0));
              let hD = getElevation(textureSampleLevel(elevationTexture, elevationSampler, uv + vec2f(0.0, step.y), 0.0));

              // Slope in meters per meter (Note: UV.y increases downward = South)
              let scale = verticalExaggeration / (8.0 * metersPerPixel);
              let dzdx = (hR - hL) * scale;
              let dzdy = (hU - hD) * scale; // Positive = slope facing North

              // Build local East-North-Up (ENU) basis vectors from the globe's radialNormal
              let worldUp = vec3f(0.0, 1.0, 0.0); // Adjust if your globe uses Z-up (vec3f(0.0, 0.0, 1.0))
              let east = normalize(cross(worldUp, radialNormal));
              let north = cross(radialNormal, east);

              // Combine slopes with radialNormal
              return normalize(radialNormal - east * dzdx - north * dzdy);
            }
          `,
          preliminaryContribution: `
            if(params.globalOpacity < 0.1) {
              discard;
            }

            ${params.material.fragmentChunks?.preliminaryContribution ?? ''}
          `,
          additionalContribution: `
            ${declareLightingFeatures}

            if(features.useSunLight == 1 && features.useSunShadows == 1) {
              // 2. Terrain hillshade from Terrarium DEM
              let terrainNormal = getTerrainWorldNormal(
                elevationTexture,
                elevationSampler,
                fsInput.elevationUv,
                planetUp,
                tile.metersPerPixel,
                1.1 // Vertical exaggeration (1.0 = true scale, 1.5–2.0 = crisp cartographic relief)
              );

              // Signed difference between terrain slope lighting and flat ground (-1.0 to +1.0)
              // Negative = facing away from sun, 0.0 = flat plain, Positive = facing sun
              let slopeDelta = dot(terrainNormal, sunDir) - planetSunDot;

              // Soft S-curve transition (no hard clamp edges or 0.0 cutoff!)
              // Ease smoothly from shaded slope (-0.45) through flat plain (0.0) to sunlit slope (+0.45)
              let softSlope = smoothstep(-0.45, 0.45, slopeDelta);
              let hillshade = mix(0.72, 1.28, softSlope);

              // Fade out hillshade smoothly near the terminator so night side stays clean
              let reliefStrength = smoothstep(-0.05, 0.15, planetSunDot);
              finalHillshade = mix(1.0, hillshade, reliefStrength * 0.65);

              let moonSlopeDelta = dot(terrainNormal, moonDir) - planetMoonDot;

              let moonSoftSlope = smoothstep(-0.45, 0.45, moonSlopeDelta);
              let moonHillshade = mix(0.72, 1.28, moonSoftSlope);

              // Fade out hillshade smoothly near the terminator so night side stays clean
              let moonReliefStrength = smoothstep(-0.05, 0.15, planetMoonDot);
              finalMoonHillshade = mix(1.0, moonHillshade, moonReliefStrength * 0.65);
            }

            ${applyLightingFeatures}

            if(debug.debugZoom == 1) {
              outputColor.rgb = vec3(f32(tile.current[2].element) / 20.0, f32(debug.elevationZoom) / 20.0, 0.0);
            }

            if(debug.elevation == 1) {
              let elevation = fsInput.elevation / 9000.0;
              outputColor.rgb = vec3(elevation);
            }

            outputColor.a *= params.globalOpacity;

            ${params.material.fragmentChunks?.additionalContribution ?? ''}
          `,
        },
      },
    }

    return params
  }

  setMesh() {
    const baseConfig = this.terraFirma.config.tileMeshesParams ?? {}

    const params = {
      ...baseConfig,
      bindings: [
        ...(baseConfig.bindings ?? []),
        this.terraFirma.bindings.globe,
        this.terraFirma.bindings.colors,
        this.terraFirma.bindings.features,
      ],
      material: {
        ...baseConfig.material,
        shading: baseConfig.material?.shading ?? this.terraFirma.config.defaultShading ?? 'Unlit',
        baseColorTexture: {
          texture: this.satelliteTexture,
          sampler: this.tilesManager.satelliteSampler,
        },
      },
      uniforms: {
        ...baseConfig.uniforms,
        ...{
          tile: {
            struct: {
              current: {
                type: 'array<u32>',
                value: this.tile,
              },
              metersPerPixel: {
                type: 'f32',
                value: this.getMetersPerPixel(this.elevationTile.tile[2], this.elevationTile.tile[1]),
              },
            },
          },
          params: {
            struct: {
              skirtDepth: {
                type: 'f32',
                value: 3000.0,
              },
              elevationMapEncoding: {
                type: 'u32',
                value:
                  this.elevationTile.provider.encoding === 'terrarium'
                    ? 1
                    : this.elevationTile.provider.encoding === 'hypso'
                      ? 2
                      : 0,
              },
              // This is used to eventually force rendering of a mesh with opacity 0 (discard in fs)
              // To force compile and render the mesh at least once so it can be considered ready
              // Before eventually set its visible property to false so it is not rendered anymore
              globalOpacity: {
                type: 'f32',
                value: 0,
              },
              resolution: {
                type: 'vec2f',
                value: new Vec2(
                  this.renderer.boundingRect.width * this.renderer.pixelRatio,
                  this.renderer.boundingRect.height * this.renderer.pixelRatio,
                ),
              },
            },
          },
          debug: {
            struct: {
              elevationZoom: {
                type: 'u32',
                value: this.elevationTile.tile[2],
              },
              debugZoom: {
                type: 'u32',
                value: this.tilesManager.state.debugZoom ? 1 : 0,
              },
              elevation: {
                type: 'u32',
                value: this.tilesManager.state.debugElevation ? 1 : 0,
              },
            },
          },
        },
      },
    }

    this.mesh = new LitMesh(this.renderer, {
      label: `Tile [${this.tile[0]}, ${this.tile[1]}, ${this.tile[2]}]`,
      geometry: this.geometry,
      frustumCulling: false,
      // cullMode: 'none',
      textures: [this.elevationTexture],
      samplers: [this.tilesManager.elevationSampler],
      depthCompare: 'greater', // reverse Z
      ...params,
    })

    this.mesh
      .onBeforeRender(() => {
        if (
          !this.ready &&
          !this.readyCallbackRegistered &&
          this.mesh?.ready &&
          this.elevationTexture?.sourcesUploaded &&
          this.satelliteTexture?.sourcesUploaded
        ) {
          this.readyCallbackRegistered = true

          this.renderer.onBeforeRenderScene.add(
            () => {
              this.ready = true
              this.setGlobalOpacity(1)
              this.onMeshReady()
            },
            { once: true },
          )
        }
      })
      .onRender(() => {
        if (
          this.ready &&
          (!this.elevationTexture?.options.fromTexture.texture || !this.satelliteTexture?.options.fromTexture.texture)
        ) {
          // avoid rendering a tile mesh is one of the texture has been destroyed
          this.setVisibility(false)
        }
      })
      .onAfterResize(() => {
        this.mesh.uniforms.params.resolution.value.set(
          this.renderer.boundingRect.width * this.renderer.pixelRatio,
          this.renderer.boundingRect.height * this.renderer.pixelRatio,
        )
      })

    this.mesh.parent = this.parent
  }

  setVisibility(visible = false) {
    this.visible = visible

    if (this.mesh) {
      this.mesh.visible = visible
    }
  }

  setGlobalOpacity(opacity = 0) {
    if (this.mesh) {
      this.mesh.uniforms.params.globalOpacity.value = opacity
    }
  }

  setDebugZoom(debugZoom = false) {
    if (this.mesh) {
      this.mesh.uniforms.debug.debugZoom.value = debugZoom ? 1 : 0
    }
  }

  setDebugElevation(debugElevation = false) {
    if (this.mesh) {
      this.mesh.uniforms.debug.elevation.value = debugElevation ? 1 : 0
    }
  }

  setPosition(position = new Vec3()) {
    if (this.mesh) {
      this.position.copy(position)
    }
  }

  destroy() {
    this.elevationTexture?.destroy()
    this.elevationTexture = undefined
    this.satelliteTexture?.destroy()
    this.satelliteTexture = undefined
    this.mesh?.remove()
  }
}
