import { gsap } from 'gsap'
import {
  GPUDeviceManager,
  GPUCameraRenderer,
  Vec3,
  LitMesh,
  sRGBToLinear,
  DirectionalLight,
  BufferBinding,
  AmbientLight,
  LitMeshMaterialParams,
} from 'gpu-curtains'
import { GPUCameraRendererParams, LitMeshParameters } from 'gpu-curtains'
import { GlobeOrbitControls, GlobeOrbitControlsBaseParams } from './controls/GlobeOrbitControls.js'

import TilesManager from './TilesManager/TilesManager.js'
import type { POI, TilesManagerBaseConfig, TilesManagerBaseOptions } from './TilesManager/TilesManager.js'

// only for gui
import { defaultTilesConfig } from './config/config.js'
import { EARTH_RADIUS } from './config/constants.js'
import { lonLatOffsetToWorld, lonLatToWorld } from './utils/earth-coordinates.js'
import { TilesProviders } from './types/providers.js'
import { GeographicCoordinates, GlobeOffset } from './types/geographic.js'
import { Sky } from './Sky/Sky.js'
import { atmosphericConstants } from './shaders/chunks/atmospheric-constants.js'
import { calculateAerialPerspective } from './shaders/chunks/calculate-aerial-perspective.js'
import { getVertexAerialPerspective } from './shaders/chunks/get-vertex-aerial-perspective.js'
import { applyLightingFeatures, declareLightingFeatures } from './shaders/chunks/apply-lighting-features.js'
import TileMesh from './Tiles/TileMesh.js'

export interface TerraFirmaBaseOptions extends TilesManagerBaseConfig {
  renderer?: Omit<
    GPUCameraRendererParams,
    'camera' | 'deviceManager' | 'container' | 'autoResize' | 'context' | 'renderPass'
  >
  controls?: Omit<GlobeOrbitControlsBaseParams, 'target' | 'targetElevation' | 'up'>
  cameraOffset?: Partial<GlobeOffset>
  useFog?: boolean
  useSky?: boolean
  useSunLight?: boolean
  useSunShadows?: boolean
  useWorkers?: boolean
  currentDate?: Date
  fog?: {
    dayIntensity?: number
    nightIntensity?: number
  }
  defaultShading?: LitMeshMaterialParams['shading']
  tileMeshesParams?: LitMeshParameters
}

export interface TerraFirmaOptions extends Omit<TerraFirmaBaseOptions, 'providers'> {
  container: string | HTMLElement
  poi: POI
  providers?: TilesProviders
}

export default class TerraFirma {
  options: NonNullable<TerraFirmaOptions>

  config!: NonNullable<TerraFirmaBaseOptions>
  tilesManager!: TilesManager

  dpr!: number
  deviceManager!: GPUDeviceManager
  renderer!: GPUCameraRenderer
  scene!: GPUCameraRenderer['scene']
  camera!: GPUCameraRenderer['camera']
  controls!: GlobeOrbitControls

  poi!: POI

  ambient!: AmbientLight
  sun!: DirectionalLight
  sky: Sky | undefined

  bindings: {
    globe: BufferBinding
    colors: BufferBinding
    features: BufferBinding
  }

  customMeshes: LitMesh[]

  constructor(options: TerraFirmaOptions) {
    this.options = options
    this.options.currentDate = options.currentDate

    this.customMeshes = []

    this.setConfig()

    this.setPOI(
      this.options.poi && this.options.poi.latitude !== undefined && this.options.poi.longitude !== undefined
        ? this.options.poi
        : {
            latitude: 0,
            longitude: 0,
          },
    )

    console.log(this)
  }

  async init() {
    await this.setRenderer()

    this.createMaterialBindings()
    this.setSky()

    this.initTilesManager()
  }

  setPOI(poi: POI) {
    this.poi = poi
  }

  updatePOI(poi = { longitude: 0, latitude: 0 }, animation: { duration: number } | boolean = false) {
    const previousPOI = this.poi
    this.poi = poi

    if (this.tilesManager) {
      if (!animation || !previousPOI) {
        this.tilesManager.setPOI(poi)
      } else {
        this.getPointAltitude(this.poi).then((altitude) => {
          const { longitude, latitude } = this.poi

          // Exact POI position, including its altitude.
          const poiWorld = lonLatToWorld({ longitude, latitude }, altitude)

          const newTarget = new Vec3(poiWorld.x, poiWorld.y, poiWorld.z)

          // Offset around POI.
          const newPosition = newTarget.clone().add(
            lonLatOffsetToWorld(this.config.cameraOffset as GlobeOffset, {
              longitude,
              latitude,
            }),
          )

          this.controls?.flyTo({
            position: newPosition,
            target: newTarget,
            ...(animation && typeof animation === 'object' && { duration: animation.duration }),
            onComplete: () => {
              this.tilesManager.poi = this.poi
            },
          })
        })
      }
    }
  }

  async getPointAltitude(
    point: GeographicCoordinates = {
      latitude: 0,
      longitude: 0,
    },
    exactAltitude = true,
  ): Promise<number> {
    return this.tilesManager?.getPointAltitude(point, exactAltitude)
  }

  async getPoint3DPosition(
    point: GeographicCoordinates = {
      latitude: 0,
      longitude: 0,
    },
  ): Promise<Vec3> {
    const altitude = await this.getPointAltitude(point, true)
    const pointToWorld = lonLatToWorld(point, altitude)
    return new Vec3(pointToWorld.x, pointToWorld.y, pointToWorld.z)
  }

  setConfig() {
    const {
      container,
      renderer: rendererOptions,
      controls: controlsOptions,
      cameraOffset: cameraOffsetOptions,
      fog: fogOptions,
      ...baseOptions
    } = this.options

    const {
      renderer: rendererDefault,
      controls: controlsDefault,
      cameraOffset: cameraOffsetDefault,
      fog: fogDefault,
      ...defaultConfig
    } = defaultTilesConfig

    const renderer = { ...rendererDefault, ...rendererOptions }
    const controls = { ...controlsDefault, ...controlsOptions }
    const cameraOffset = { ...cameraOffsetDefault, ...cameraOffsetOptions }
    const fog = { ...fogDefault, ...fogOptions }

    this.config = {
      ...defaultConfig,
      ...baseOptions,
      renderer,
      controls,
      cameraOffset,
      fog,
    }

    this.config.tileMeshesParams = TileMesh.patchTileMeshParams({ ...this.options.tileMeshesParams })
  }

  async setRenderer() {
    this.dpr = Math.min(1.5, window.devicePixelRatio)

    this.deviceManager = new GPUDeviceManager({
      label: '3D map renderer device manager',
      autoRender: false,
      adapterOptions: {
        minFeatureLevel: 'compatibility',
      },
    })

    await this.deviceManager.init()

    gsap.ticker.add(() => this.deviceManager.render())

    this.renderer = new GPUCameraRenderer({
      deviceManager: this.deviceManager,
      container: this.options.container,
      pixelRatio: this.dpr,
      ...this.config.renderer,
      renderPass: {
        depthFormat: 'depth32float',
        depthClearValue: 0,
      },
      camera: {
        near: 1,
        far: 200_000,
        reversePerspective: true,
      },
    })

    this.scene = this.renderer.scene
    this.camera = this.renderer.camera

    this.controls = new GlobeOrbitControls({
      camera: this.camera,
      element: this.renderer!.domElement!.element,
      ...this.config.controls,
    })

    this.ambient = new AmbientLight(this.renderer, {
      intensity: 2.5,
      // intensity: 0.45,
      // color: new Vec3(74, 96, 133).divideScalar(255),
    })

    this.sun = new DirectionalLight(this.renderer, {
      // hard coded in aerial perspective and sky shaders
      intensity: 0,
    })

    this.renderer.onBeforeRender(() => this.render())
  }

  createMaterialBindings() {
    const globe = new BufferBinding({
      label: 'Globe',
      name: 'globe',
      bindingType: 'uniform',
      struct: {
        earthRadius: {
          type: 'f32',
          value: EARTH_RADIUS,
        },
        sunPosition: {
          type: 'vec3f',
          value: this.sun.position,
        },
        dayFogIntensity: {
          type: 'f32',
          value: this.config.fog.dayIntensity,
        },
        nightFogIntensity: {
          type: 'f32',
          value: this.config.fog.nightIntensity,
        },
      },
    })

    const colors = new BufferBinding({
      label: 'Colors',
      name: 'colors',
      bindingType: 'uniform',
      struct: {
        sunset: {
          type: 'vec3f',
          value: sRGBToLinear(new Vec3(1.04, 0.94, 0.86)),
        },
        nightBase: {
          type: 'vec3f',
          value: sRGBToLinear(new Vec3(0.032, 0.042, 0.055)),
        },
        nightTint: {
          type: 'vec3f',
          value: sRGBToLinear(new Vec3(0.32, 0.37, 0.48)),
        },
        nightSky: {
          type: 'vec3f',
          value: sRGBToLinear(new Vec3(0.04, 0.06, 0.1)),
        },
      },
    })

    const features = new BufferBinding({
      label: 'Features',
      name: 'features',
      bindingType: 'uniform',
      struct: {
        // TODO
        useSunLight: {
          type: 'u32',
          value: 1,
        },
        useSunShadows: {
          type: 'u32',
          value: 1,
        },
        useFog: {
          type: 'u32',
          value: this.config.useFog ? 1 : 0,
        },
      },
    })

    this.bindings = {
      globe,
      colors,
      features,
    }
  }

  initTilesManager() {
    const basicOptions: TilesManagerBaseOptions = {
      useWorkers: this.config.useWorkers,
      parent: this.scene,
      poi: this.poi,
      providers: this.config.providers,
      onPOIAltitude: (altitude: number) => {
        this.setCameraFromPOI(altitude)
      },
      onCameraUpdate: (altitude: number) => {
        this.sky?.updateCameraProjection()
      },
      onIdle: () => {
        this.config?.onIdle()
      },
    }

    const options = { ...this.config, ...basicOptions }

    this.tilesManager = new TilesManager(this, options)
  }

  async updateProvider<T extends keyof TilesProviders>(type: T, provider: TilesProviders[T]) {
    await this.tilesManager?.updateProvider(type, provider)
  }

  setCameraFromPOI(altitude = 10_000) {
    const { longitude, latitude } = this.poi

    // Exact POI position, including its altitude.
    const poiWorld = lonLatToWorld({ longitude, latitude }, altitude)

    const target = new Vec3(poiWorld.x, poiWorld.y, poiWorld.z)

    // Local up: radial direction away from Earth's center.
    const up = target.clone().normalize()

    // Offset around POI.
    const position = target.clone().add(
      lonLatOffsetToWorld(this.config.cameraOffset as GlobeOffset, {
        longitude,
        latitude,
      }),
    )

    this.controls.reset({
      position,
      target,
      targetElevation: altitude,
      up,
    })
  }

  setCamera({ position = this.camera.position, target = this.controls.target }: { position: Vec3; target: Vec3 }) {
    const up = target.clone().normalize()

    this.controls.reset({
      position,
      target,
      up,
    })
  }

  get tileMeshes() {
    return [...this.tilesManager.mapTilesManager?.mapTiles]?.map(([_key, mapTile]) => mapTile.tileMesh) ?? []
  }

  patchLitMeshParams(params: Omit<LitMeshParameters, 'depthCompare'>): Omit<LitMeshParameters, 'depthCompare'> {
    if (!params.material) {
      params.material = {
        additionalVaryings: [],
        vertexChunks: {},
        fragmentChunks: {},
      }
    } else {
      if (!params.material.additionalVaryings) {
        params.material.additionalVaryings = []
      }

      if (!params.material.vertexChunks) {
        params.material.vertexChunks = {}
      }

      if (!params.material.fragmentChunks) {
        params.material.fragmentChunks = {}
      }
    }

    params.material.additionalVaryings = [
      ...params.material.additionalVaryings,
      ...[
        {
          name: 'aerialInScattering',
          type: 'vec3f',
        },
        {
          name: 'aerialTransmittance',
          type: 'vec3f',
        },
      ],
    ]

    // vertex
    params.material.vertexChunks.additionalHead = `
      ${params.material.vertexChunks.additionalHead ?? ''}

      const PI = ${Math.PI};
      ${atmosphericConstants}
      ${calculateAerialPerspective}
      `

    params.material.vertexChunks.additionalContribution = `
      ${params.material.vertexChunks.additionalContribution ?? ''}

      ${getVertexAerialPerspective}
      `

    // fragment
    params.material.fragmentChunks.additionalContribution = `
      ${declareLightingFeatures}
      ${applyLightingFeatures}

      ${params.material.fragmentChunks.additionalContribution ?? ''}
      `

    // patch bindings
    params.bindings = [
      ...(params.bindings ?? []),
      ...[this.bindings.globe, this.bindings.colors, this.bindings.features],
    ]

    if (!params.material.shading) {
      params.material.shading = this.config.defaultShading ?? 'Unlit'
    }

    return params
  }

  /**
   * Adds a custom mesh to the scene, lit by sun and atmosphere settings as are the tiles.
   * @param params
   * @returns
   */
  addLitMesh(params: Omit<LitMeshParameters, 'depthCompare'>): LitMesh {
    params = this.patchLitMeshParams(params)

    const mesh = new LitMesh(this.renderer, {
      ...params,
      depthCompare: 'greater-equal',
    })

    this.customMeshes.push(mesh)
    return mesh
  }

  /**
   * Calculates real-time Sun position in Earth-Centered Earth-Fixed (ECEF) space
   * mapped to a standard Y-up 3D engine (like gpu-curtains).
   *
   * Coordinate Convention:
   * +Y = North Pole (90° N)
   * +Z = Prime Meridian at Equator (0° N, 0° E)
   * +X = 90° East at Equator (0° N, 90° E)
   */
  getRealTimeSunPositionECEF(position = new Vec3(), date = new Date(), scaleFactor = 1_000_000) {
    const rad = Math.PI / 180
    const AU_IN_METERS = 149597870700

    // 1. Julian Date & Centuries since J2000.0
    const jd = date.getTime() / 86400000 + 2440587.5
    const T = (jd - 2451545.0) / 36525.0

    // 2. Solar Mean Longitude & Mean Anomaly
    const L0 = (280.46646 + T * (36000.76983 + T * 0.0003032)) % 360
    const M = (357.52911 + T * (35999.05029 - 0.0001537 * T)) % 360
    const Mrad = M * rad

    // 3. Equation of Center & True Ecliptic Longitude
    const C =
      (1.914602 - T * (0.004817 + 0.000014 * T)) * Math.sin(Mrad) +
      (0.019993 - 0.000101 * T) * Math.sin(2 * Mrad) +
      0.000289 * Math.sin(3 * Mrad)
    const trueLongitude = (L0 + C) * rad

    // 4. Sun Distance (scaled to avoid float32 jitter in shaders)
    const eccentricity = 0.016708634 - T * (0.000042037 + 0.0000001267 * T)
    const trueAnomaly = (M + C) * rad
    const distanceAU = (1.000001018 * (1 - eccentricity * eccentricity)) / (1 + eccentricity * Math.cos(trueAnomaly))
    const r = (distanceAU * AU_IN_METERS) / scaleFactor

    // 5. Obliquity of the Ecliptic (Axial Tilt)
    const obliquity = (23.439291 - T * 0.0130042) * rad

    // 6. ECI (Earth-Centered Inertial) Coordinates
    const xECI = r * Math.cos(trueLongitude)
    const yECI = r * Math.cos(obliquity) * Math.sin(trueLongitude)
    const zECI = r * Math.sin(obliquity) * Math.sin(trueLongitude)

    // 7. Rotate by Greenwich Mean Sidereal Time (GMST) to get ECEF
    const gmstDeg = 280.46061837 + 360.98564736629 * (jd - 2451545.0) + 0.000387933 * T * T - (T * T * T) / 38710000
    const theta = (gmstDeg % 360) * rad

    const cosT = Math.cos(theta)
    const sinT = Math.sin(theta)

    // ECEF in Astronomical Z-Up (X = Prime Meridian, Y = 90°E, Z = North Pole)
    const xECEF = xECI * cosT + yECI * sinT
    const yECEF = -xECI * sinT + yECI * cosT
    const zECEF = zECI

    // 8. Map to gpu-curtains Y-Up World Space (+Y = North, +Z = Prime Meridian, +X = 90°E)
    return position.set(yECEF, zECEF, xECEF)
  }

  setSky() {
    this.config.currentDate = new Date()
    this.getRealTimeSunPositionECEF(this.sun.position, this.options.currentDate ?? this.config.currentDate)
    this.sky = new Sky(this)
    this.useSky(this.options.useSky)
  }

  setCurrentDate(date = new Date()) {
    this.options.currentDate = date
    this.config.currentDate = date
    this.getRealTimeSunPositionECEF(this.sun.position, this.config.currentDate)
  }

  useSunLight(useSunLight = true) {
    this.config.useSunLight = useSunLight
    this.bindings.features.inputs.useSunLight.value = this.config.useSunLight ? 1 : 0
  }

  useSunShadows(useSunShadows = true) {
    this.config.useSunShadows = useSunShadows
    this.bindings.features.inputs.useSunShadows.value = this.config.useSunShadows ? 1 : 0
  }

  useSky(useSky = true) {
    this.config.useSky = useSky
    if (this.sky) {
      this.sky.mesh.visible = this.config.useSky
    }
  }

  useFog(useFog = false) {
    this.config.useFog = useFog
    this.bindings.features.inputs.useFog.value = this.config.useFog ? 1 : 0
  }

  setFogIntensity(fog = this.config.fog) {
    fog = { ...this.config.fog, ...fog }
    this.config.fog = fog

    this.bindings.globe.inputs.dayFogIntensity.value = this.config.fog.dayIntensity
    this.bindings.globe.inputs.nightFogIntensity.value = this.config.fog.nightIntensity
  }

  render() {
    if (!this.options.currentDate && this.sun) {
      this.config.currentDate = new Date()
      this.getRealTimeSunPositionECEF(this.sun.position, this.config.currentDate)
    }

    if (this.tilesManager) {
      this.tilesManager.update()
    }
  }

  destroy() {
    if (this.deviceManager) {
      gsap.ticker.remove(() => this.deviceManager.render())
    }

    if (this.tilesManager) {
      this.tilesManager.destroy()
    }

    this.customMeshes.forEach((mesh) => {
      mesh.remove()
    })
    this.customMeshes = []

    this.sky?.destroy()
    this.renderer.destroy()
    this.deviceManager.destroy()
  }
}
