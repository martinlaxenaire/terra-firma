import GUI from 'lil-gui'
import TerraFirma from './src/TerraFirma'
import { POIs, DEFAULT_POI } from './config/poi'
import { tilesProviders } from './config/tiles-providers'
import { TubeGeometry } from './src/geometries/TubeGeometry'
import { BufferBinding, ShaderPass, SphereGeometry, Vec3 } from 'gpu-curtains'
import { everestConfig } from './config/everest-config'
import { EARTH_RADIUS } from './src/config/constants'

window.addEventListener('load', async () => {
  const contourBinding = new BufferBinding({
    label: 'ContourEffect',
    name: 'contourEffect',
    visibility: ['fragment'],
    bindingType: 'uniform',
    struct: {
      maskSize: {
        type: 'f32',
        value: 0,
      },
      minorContourDistance: {
        type: 'f32',
        value: 100,
      },
    },
  })

  const terraFirma = new TerraFirma({
    container: '#canvas',
    // useWorkers: true,
    poi: POIs[DEFAULT_POI],
    // poi: everestConfig.camps[2].point,
    // issoire
    // poi: {
    //   latitude: 45.543,
    //   longitude: 3.248,
    // },
    // poi: {
    //   latitude: -31.5372,
    //   longitude: -68.5253,
    // },
    // cameraOffset: {
    //   north: 0,
    //   altitude: 10_000_000,
    // },
    // currentDate: new Date('2026-06-21T12:00:00Z'),
    // 2026 solar eclipse
    // currentDate: new Date('2026-08-12T18:30:00Z'),
    // 2027 solar eclipse
    // currentDate: new Date('2027-08-02T10:00:00Z'),
    // 2026 moon eclipse
    // currentDate: new Date('2026-03-03T11:33:00Z'),
    // renderer: {
    //   lights: false,
    // },
    // cameraOffset: { north: 2_500, west: 9_000, altitude: 1_500 },
    // Jannu East
    // poi: {
    //   latitude: 27.688,
    //   longitude: 88.0595,
    // },
    // cameraOffset: { north: 5_000, west: 4_000, altitude: -500 },
    tileMeshesParams: {
      material: {
        fragmentChunks: {
          additionalHead: `
          // Screen-space anti-aliased contour lines using dpdx/dpdy
          fn getContourLine(elevation: f32, interval: f32, pixelWidth: f32) -> f32 {
            // Normalize elevation into contour cell units (1.0 = 100m)
            let scaled = elevation / interval;

            // Screen-space rate of change per pixel (prevents thick blobs on cliffs and jagged aliases on flats)
            let deriv = length(vec2f(dpdx(scaled), dpdy(scaled)));

            // Distance to the nearest 100m contour line (0.0 right on the line, 0.5 halfway between)
            let distToLine = abs(fract(scaled + 0.5) - 0.5);

            // Convert desired pixel thickness into normalized elevation space
            let halfWidth = deriv * pixelWidth * 0.5;
            let aa = deriv * 1.25;

            // Anti-aliased line mask
            let line = 1.0 - smoothstep(halfWidth, halfWidth + aa, distToLine);

            // Fade out cleanly when contour lines become denser than ~3 pixels apart (far zoom / steep cliffs)
            let densityFade = 1.0 - smoothstep(0.25, 0.5, deriv);

            return line * densityFade;
          }
          `,
          additionalContribution: `
          let pixelElevation = fsInput.elevation;

          // Only draw contours above sea level (elevation > 1.0m avoids shoreline noise at 0m)
          // Minor contour every 100m (1.0px wide)
          let minorContour = getContourLine(pixelElevation, contourEffect.minorContourDistance, 1.0);

          // Optional: Major index contour every 500m (7000m, 7500m, 8000m...) at 1.8px wide
          let majorContour = getContourLine(pixelElevation, contourEffect.minorContourDistance * 5.0, 2.0);

          let contourColor = vec3f(1.0, 0.95, 0.85); // Warm off-white / topographic ink
          let lineStrength = max(minorContour * 0.35, majorContour * 0.7);

          // let baseContourColor = vec3(0.05);
          let baseContourColor = outputColor.rgb;

          let countourLines = select(baseContourColor, contourColor, fsInput.elevation > 0.0);

          let contour = vec4f(
            mix(baseContourColor, countourLines, lineStrength),
            outputColor.a
          );

          let screenCenter = params.resolution * 0.5;
          let distFromCenter = distance(fsInput.position.xy, screenCenter);
          // Define lens radius as a fraction of the smaller screen dimension (e.g., 25% to 40% radius)
          let minScreenDim = sqrt(pow(params.resolution.x, 2.0) + pow(params.resolution.y, 2.0));

          let maskSize = saturate(1.0 - contourEffect.maskSize);
          let innerRadius = minScreenDim * maskSize * 0.5; // Full opacity inside 20% radius
          let outerRadius = minScreenDim * maskSize * 0.6; // Smoothly fades to 0 at 38% radius
          // Radial mask: 1.0 at screen center -> 0.0 outside outerRadius
          let centerMask = 1.0 - smoothstep(innerRadius, outerRadius, distFromCenter);

          outputColor = mix(contour, outputColor, centerMask);
          `,
        },
      },
      bindings: [contourBinding],
      // uniforms: {
      //   contourEffect: {
      //     visibility: ['fragment'],
      //     struct: {
      //       maskSize: {
      //         type: 'f32',
      //         value: 0,
      //       },
      //     },
      //   },
      // },
    },
  })

  await terraFirma.init()

  const pathToEverestMeshes = []
  const sphereGeometry = new SphereGeometry()

  everestConfig.camps.forEach((camp) => {
    const campMesh = terraFirma.addLitMesh({
      label: camp.label,
      geometry: sphereGeometry,
      material: {
        color: new Vec3(1, 0, 0),
      },
    })

    campMesh.scale.set(everestConfig.campsScale)
    campMesh.position.copy(camp.position)

    pathToEverestMeshes.push(campMesh)
  })

  everestConfig.paths.forEach((path, index) => {
    const pathGeometry = new TubeGeometry({
      points: [everestConfig.camps[index].position, ...path.positions, everestConfig.camps[index + 1].position],
      radius: everestConfig.pathRadius,
    })

    const pathMesh = terraFirma.addLitMesh({
      label: path.label,
      geometry: pathGeometry,
      material: {
        color: new Vec3(1, 0, 0),
      },
    })

    pathToEverestMeshes.push(pathMesh)

    // degug paths positions
    //     path.positions.forEach((position) => {
    //       const debugMesh = terraFirma.addLitMesh({
    //         geometry: sphereGeometry,
    //         material: {
    //           color: new Vec3(0, 1, 0),
    //         },
    //       })
    //
    //       debugMesh.scale.set(everestConfig.pathRadius * 1.25)
    //       debugMesh.position.copy(position)
    //
    //       pathToEverestMeshes.push(debugMesh)
    //     })
  })

  //   const toonShaderFs = /* wgsl */ `
  //     fn luma(c: vec3<f32>) -> f32 {
  //         return dot(c, vec3<f32>(0.299, 0.587, 0.114));
  //     }
  //
  //     fn sobelEdge(uv: vec2<f32>) -> f32 {
  //         // let ts = params.texelSize;
  //         let ts = vec2f(textureDimensions(renderTexture));
  //
  //         let tl = luma(textureSample(renderTexture, defaultSampler, uv + vec2<f32>(-ts.x, -ts.y)).rgb);
  //         let t  = luma(textureSample(renderTexture, defaultSampler, uv + vec2<f32>(  0.0, -ts.y)).rgb);
  //         let tr = luma(textureSample(renderTexture, defaultSampler, uv + vec2<f32>( ts.x, -ts.y)).rgb);
  //         let l  = luma(textureSample(renderTexture, defaultSampler, uv + vec2<f32>(-ts.x,   0.0)).rgb);
  //         let r  = luma(textureSample(renderTexture, defaultSampler, uv + vec2<f32>( ts.x,   0.0)).rgb);
  //         let bl = luma(textureSample(renderTexture, defaultSampler, uv + vec2<f32>(-ts.x,  ts.y)).rgb);
  //         let b  = luma(textureSample(renderTexture, defaultSampler, uv + vec2<f32>(  0.0,  ts.y)).rgb);
  //         let br = luma(textureSample(renderTexture, defaultSampler, uv + vec2<f32>( ts.x,  ts.y)).rgb);
  //
  //         let gx = -tl - 2.0 * l - bl + tr + 2.0 * r + br;
  //         let gy = -tl - 2.0 * t - tr + bl + 2.0 * b + br;
  //         return length(vec2<f32>(gx, gy));
  //     }
  //
  //     struct VSOutput {
  //       @builtin(position) position: vec4f,
  //       @location(0) uv: vec2f,
  //     };
  //
  //     @fragment fn main(fsInput: VSOutput) -> @location(0) vec4<f32> {
  //         let color = textureSample(renderTexture, defaultSampler, fsInput.uv).rgb;
  //
  //         // 1. Quantize colors into discrete bands
  //         let quantized = floor(color * params.colorSteps) / params.colorSteps;
  //
  //         // 2. Detect edges and blend outline
  //         let edge = sobelEdge(fsInput.uv);
  //         let outlineMask = step(params.edgeThreshold, edge);
  //
  //         let finalColor = mix(quantized, params.outlineColor, outlineMask);
  //         return vec4<f32>(finalColor, 1.0);
  //     }
  //     `

  // const toonShaderPass = new ShaderPass(terraFirma.renderer, {
  //   shaders: {
  //     fragment: {
  //       code: toonShaderFs,
  //     },
  //   },
  //   uniforms: {
  //     params: {
  //       struct: {
  //         colorSteps: {
  //           type: 'f32',
  //           value: 3,
  //         },
  //         edgeThreshold: {
  //           type: 'f32',
  //           value: 0.25,
  //         },
  //         outlineColor: {
  //           type: 'vec3f',
  //           value: new Vec3(0.05),
  //         },
  //       },
  //     },
  //   },
  // })

  const bwFs = `
    struct VSOutput {
      @builtin(position) position: vec4f,
      @location(0) uv: vec2f,
    };

    @fragment fn main(fsInput: VSOutput) -> @location(0) vec4f {
      var color: vec4f = textureSample(renderTexture, defaultSampler, fsInput.uv);
      var grayscale: vec3f = vec3(color.r * 0.3 + color.g * 0.59 + color.b * 0.11);
      return vec4(grayscale, color.a);
    }
    `

  // const bwShaderPass = new ShaderPass(terraFirma.renderer, {
  //   shaders: {
  //     fragment: {
  //       code: bwFs,
  //     },
  //   },
  // })

  // const testPoints = [
  //   {
  //     latitude: 27.9812,
  //     longitude: 86.92898,
  //   },
  // ]
  // const testPathPoints = Promise.all(testPoints.map((point) => terraFirma.getPoint3DPosition(point))).then((points) => {
  //   points.forEach((point) => console.log(`new Vec3(${point.x}, ${point.y}, ${point.z}),`))
  // })

  const gui = new GUI()
  //gui.close()

  const mapFolder = gui.addFolder('Map')
  mapFolder
    .add(
      { poi: DEFAULT_POI },
      'poi',
      Object.keys(POIs).reduce((obj, poi) => ({ ...obj, [POIs[poi].name]: poi }), {}),
    )
    .onChange((value) => {
      terraFirma.updatePOI(POIs[value], true)
    })
    .name('POI')

  mapFolder
    .add({ showPathToEverest: true }, 'showPathToEverest')
    .onChange((value) => {
      pathToEverestMeshes.forEach((mesh) => (mesh.visible = value))
    })
    .name('Show Everest route')

  const topographicLines = mapFolder.addFolder('Topographic lines effect')

  topographicLines
    .add(contourBinding.inputs.maskSize, 'value', 0, 1, 0.01)
    // .onChange((value) => {
    //   contourBinding.inputs.maskSize.value = value
    //   // terraFirma.tileMeshes.forEach((tileMesh) => (tileMesh.mesh.uniforms.contourEffect.maskSize.value = value))
    // })
    .name('Mask effect')

  topographicLines.add(contourBinding.inputs.minorContourDistance, 'value', 10, 250, 5).name('Lines distances')

  const lightingFolder = mapFolder.addFolder('Lighting')

  lightingFolder.add(terraFirma.ambient, 'intensity', 0, 4, 0.1).name('Ambient intensity')

  const dayCycleFolder = lightingFolder.addFolder('Day/night')

  dayCycleFolder
    .add({ useSunLight: terraFirma.config.useSunLight }, 'useSunLight')
    .onChange((value) => {
      terraFirma.useSunLight(value)
    })
    .name('Use sunlight')

  dayCycleFolder
    .add({ useSunShadows: terraFirma.config.useSunShadows }, 'useSunShadows')
    .onChange((value) => {
      terraFirma.useSunShadows(value)
    })
    .name('Use sun shadows')

  const initialDate = terraFirma.options.currentDate ? new Date(terraFirma.options.currentDate) : undefined

  dayCycleFolder
    .add({ hourOffset: 0 }, 'hourOffset', -12, 12, 0.01)
    .onChange((value) => {
      const now = initialDate ?? new Date()
      const newDate = new Date(now.getTime() + value * 60 * 60 * 1000)
      terraFirma.setCurrentDate(newDate)
    })
    .name('Hour offset')

  const skyFolder = mapFolder.addFolder('Sky')

  skyFolder
    .add({ useSky: terraFirma.config.useSky }, 'useSky')
    .onChange((value) => {
      terraFirma.useSky(value)
    })
    .name('Display sky')

  skyFolder.add(terraFirma.sky.mesh.uniforms.params.viewSamples, 'value', 2, 20, 1).name('View samples')

  const fogFolder = mapFolder.addFolder('Fog')

  fogFolder
    .add({ useFog: terraFirma.config.useFog }, 'useFog')
    .onChange((value) => {
      terraFirma.useFog(value)
    })
    .name('Use fog')

  fogFolder
    .add({ dayIntensity: terraFirma.config.fog.dayIntensity }, 'dayIntensity', 0, 2, 0.05)
    .onChange((value) => {
      terraFirma.setFogIntensity({ dayIntensity: value })
    })
    .name('Day intensity')

  fogFolder
    .add({ nightIntensity: terraFirma.config.fog.nightIntensity }, 'nightIntensity', 0, 2, 0.05)
    .onChange((value) => {
      terraFirma.setFogIntensity({ nightIntensity: value })
    })
    .name('Night intensity')

  const camFolder = gui.addFolder('Camera')
  camFolder.add(terraFirma.camera, 'fov', 20, 100, 1).onChange((value) => {
    if (terraFirma.camera) {
      terraFirma.camera.fov = value
    }
  })

  const debugFolder = gui.addFolder('Debug')
  debugFolder.close()

  debugFolder
    .add({ debugZoom: false }, 'debugZoom')
    .onChange((value) => {
      if (terraFirma.tilesManager) {
        terraFirma.tilesManager.setDebugZoom(value)
      }
    })
    .name('Display zoom levels')

  debugFolder
    .add({ debugElevation: false }, 'debugElevation')
    .onChange((value) => {
      if (terraFirma.tilesManager) {
        terraFirma.tilesManager.setDebugElevation(value)
      }
    })
    .name('Display elevation')

  const tMFolder = gui.addFolder('Tiles manager')

  tMFolder
    .add(
      {
        elevation: Object.values(tilesProviders.elevation).find(
          (provider) => provider.label === terraFirma.config.providers.elevation.label,
        ).label,
      },
      'elevation',
      Object.keys(tilesProviders.elevation).reduce(
        (obj, provider) => ({ ...obj, [tilesProviders.elevation[provider].label]: provider }),
        {},
      ),
    )
    .onChange((value) => {
      if (terraFirma.tilesManager) terraFirma.updateProvider('elevation', tilesProviders.elevation[value])
    })

  tMFolder
    .add(
      {
        satellite: Object.values(tilesProviders.satellite).find(
          (provider) => provider.label === terraFirma.config.providers.satellite.label,
        ).label,
      },
      'satellite',
      Object.keys(tilesProviders.satellite).reduce(
        (obj, provider) => ({ ...obj, [tilesProviders.satellite[provider].label]: provider }),
        {},
      ),
    )
    .onChange((value) => {
      if (terraFirma.tilesManager) terraFirma.updateProvider('satellite', tilesProviders.satellite[value])
    })
})
