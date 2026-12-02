import { atmosphericConstants } from './chunks/atmospheric-constants.js'
import { calculateAerialPerspective } from './chunks/calculate-aerial-perspective.js'
import { getSphereEclipseFactor } from './chunks/get-sphere-eclipse-factor.js'

export const skyFs = `
  const PI = ${Math.PI};

  ${atmosphericConstants}
  ${calculateAerialPerspective}
  ${getSphereEclipseFactor}

  fn densityAt(position: vec3f, earthRadius: f32) -> f32 {
    let altitude = max(length(position) - earthRadius, 0.0);

    return exp(-altitude / RAYLEIGH_HEIGHT);
  }

  fn mieDensityAt(position: vec3f, earthRadius: f32) -> f32 {
      let altitude = max(length(position) - earthRadius, 0.0);
      return exp(-altitude / MIE_HEIGHT);
  }

  fn rayIntersectsGround(
    position: vec3f,
    direction: vec3f,
    earthRadius: f32
  ) -> bool {
    let hit = raySphere(position, direction, earthRadius);

    return hit.x > 0.001;
  }

  fn raySphereNearestPositive(
      origin: vec3f,
      direction: vec3f,
      radius: f32
  ) -> f32 {
      let hit = raySphere(origin, direction, radius);

      if (hit.x > 0.001) {
          return hit.x;
      }

      if (hit.y > 0.001) {
          return hit.y;
      }

      return -1.0;
  }

  fn interleavedGradientNoise(pixel: vec2f) -> f32 {
      let magic = vec3f(0.06711056, 0.00583715, 52.9829189);

      return fract(
          magic.z * fract(dot(pixel, magic.xy))
      ) - 0.5;
  }

  fn getWorldRay(uv: vec2f) -> vec3f {
      // Convert UV [0, 1] to clip-space XY [-1, 1].
      // Flip Y because screen UV typically has its origin at the top-left.
      let clipXY = vec2f(
          uv.x * 2.0 - 1.0,
          1.0 - uv.y * 2.0
      );

      // Reconstruct a point on the far plane.
      // For WebGPU reverse-Z, the far depth is 0.0.
      let clipPosition = vec4f(clipXY, 0.0, 1.0);

      let worldPosition =
          projection.inverseViewProjectionMatrix * clipPosition;

      let worldPoint = worldPosition.xyz / worldPosition.w;

      return normalize(worldPoint - camera.position);
  }

  struct SunResult {
    disc: vec3f,
    glow: vec3f,
  };

  fn calculateSun(
    rayDirection: vec3f,
    sunDirection: vec3f,
    apparentScaleFactor: f32
  ) -> SunResult {
    let cosAngle = dot(rayDirection, sunDirection);

    // Scale angular radius & glow radius proportionally
    let scaledSunAngularRadius = SUN_ANGULAR_RADIUS * apparentScaleFactor;
    let scaledGlowRadius = SUN_GLOW_RADIUS * apparentScaleFactor;
    let sunCosRadius = cos(scaledSunAngularRadius);

    // Scale edge softness with angular radius so the rim stays crisp
    let edgeEps = 0.00001 * apparentScaleFactor;
    let sunDisc = smoothstep(
      sunCosRadius - edgeEps,
      sunCosRadius + edgeEps,
      cosAngle
    );

    let angle = acos(clamp(cosAngle, -1.0, 1.0));
    let glow = exp(-pow(angle / scaledGlowRadius, 2.0));

    let discColor = vec3f(1.0, 0.97, 0.88);
    let glowColor = vec3f(1.0, 0.65, 0.35);

    return SunResult(
      discColor * sunDisc * SUN_INTENSITY,
      glowColor * glow * SUN_GLOW_INTENSITY
    );
  }

  fn calculateMoon(
    rayOrigin: vec3f,
    rayDirection: vec3f,
    moonPosition: vec3f,
    moonRadius: f32,
    sunPosition: vec3f,
    sunRadius: f32,
    earthRadius: f32
  ) -> vec4f {
    let sunDirection = normalize(sunPosition);
    let toMoon = moonPosition - rayOrigin;
    let distToMoon = length(toMoon);
    let toMoonDir = toMoon / distToMoon;
    let sunProximity = smoothstep(0.92, 0.995, dot(toMoonDir, sunDirection));

    let cosAngle = dot(rayDirection, toMoonDir);
    let angle = acos(clamp(cosAngle, -1.0, 1.0));
    let angularRadius = asin(clamp(moonRadius / distToMoon, 0.0, 1.0));

    // Subtle moonlight halo (suppressed during New Moon / solar eclipse)
    let phaseAmount = max(0.0, dot(toMoonDir, sunDirection) * 0.5 + 0.5);
    let halo = exp(-pow(angle / (angularRadius * 3.5), 2.0)) * 0.08;
    let glowColor = vec3f(0.65, 0.75, 0.95) * halo * pow(phaseAmount, 2.0) * (1.0 - sunProximity);

    // Anti-aliased lunar disc coverage (1.0 inside Moon, 0.0 outside)
    let discMask = smoothstep(angularRadius + 0.00015, angularRadius - 0.00015, angle);

    if (discMask <= 0.0001) {
      return vec4f(glowColor, 0.0);
    }

    // Ray-Sphere intersection for exact 3D normal
    let oc = rayOrigin - moonPosition;
    let b = dot(oc, rayDirection);
    let c = dot(oc, oc) - moonRadius * moonRadius;
    let h = max(0.0, b * b - c);
    let t = -b - sqrt(h);

    if (t < 0.0) {
      return vec4f(glowColor, 0.0);
    }

    let hitPos = rayOrigin + rayDirection * t;
    let moonNormal = normalize(hitPos - moonPosition);

    // Procedural lunar maria & highlands
    let n1 = sin(moonNormal.x * 7.0 + moonNormal.y * 5.0) * cos(moonNormal.z * 6.0 - moonNormal.x * 4.0);
    let n2 = sin(moonNormal.y * 19.0 - moonNormal.z * 17.0) * 0.35;
    let mariaMask = smoothstep(-0.35, 0.45, n1 + n2);
    let moonAlbedo = mix(vec3f(0.42, 0.43, 0.46), vec3f(0.82, 0.81, 0.78), mariaMask);

    // Lunar phase + Earthshine
    let sunDot = dot(moonNormal, sunDirection);
    let litPhase = smoothstep(-0.03, 0.08, sunDot) * pow(max(sunDot, 0.0), 0.35);

    // Earthshine is only visible at night/twilight when looking away from the Sun,
    // NEVER during a solar eclipse when staring into the solar corona!

    let earthshine = vec3f(0.015, 0.02, 0.035) * (1.0 - phaseAmount) * (1.0 - sunProximity);

    // Lunar eclipse shadow (Earth blocking sunlight from reaching the Moon)
    let eclipseVis = getSphereEclipseFactor(
      hitPos,
      sunPosition,
      sunRadius,
      vec3f(0.0, 0.0, 0.0),
      earthRadius
    );
    let bloodMoonTint = mix(vec3f(0.45, 0.09, 0.04), vec3f(1.0), pow(eclipseVis, 0.65));

    let moonSurface = moonAlbedo * (litPhase * bloodMoonTint * 1.4 + earthshine);

    return vec4f(moonSurface + glowColor, discMask);
  }

  fn directionToEquirectangularUV(direction: vec3f) -> vec2f {
      let dir = normalize(direction);

      let longitude = atan2(dir.z, dir.x);
      let latitude = asin(clamp(dir.y, -1.0, 1.0));

      let u = 0.5 - longitude / (2.0 * PI);
      let v = 0.5 - latitude / PI;

      return vec2f(fract(u), v);
  }

  fn sampleStars(rayDirection: vec3f) -> vec3f {
      let uv = directionToEquirectangularUV(rayDirection);

      return textureSample(
          starsMap,
          defaultSampler,
          uv
      ).rgb;
  }

  struct VSOutput {
    @builtin(position) position: vec4f,
    @location(0) uv: vec2f,
  };

  @fragment fn main(fsInput: VSOutput) -> @location(0) vec4f {
    let rayDirection = getWorldRay(fsInput.uv);
    let sunDirection = normalize(globe.sunPosition);

    var stars = sampleStars(rayDirection) * 0.5;

    let noise = interleavedGradientNoise(fsInput.position.xy);

    let skyPerspective = calculateAerialPerspective(
      camera.position,
      rayDirection,
      1e20, // Sky doesn't hit terrain (terrain depth buffer occludes it)
      sunDirection,
      globe.earthRadius,
      noise,
      params.viewSamples,
      true // Quadratic sampling for long sky rays
    );

    // Compute altitude above Earth's surface (in your world units)
    let cameraAltitude = max(0.0, length(camera.position) - globe.earthRadius);

    let altitudeT = smoothstep(0.0, ATMOSPHERE_HEIGHT, cameraAltitude);
    // 2.8x larger near the surface -> 1.0x true physical size in space
    let apparentScaleFactor = mix(2.8, 1.0, altitudeT);

    let cameraEclipseVis = getSphereEclipseFactor(
      camera.position,
      globe.sunPosition,
      globe.sunRadius,
      globe.moonPosition,
      globe.moonRadius
    );
    let eclipseSkyDim = mix(0.08, 1.0, pow(cameraEclipseVis, 1.5));

    var hdrColor = skyPerspective.inScattering * eclipseSkyDim;

    let groundHit = raySphere(camera.position, rayDirection, globe.earthRadius);
    if (groundHit.x <= 0.0) {
      let sun = calculateSun(rayDirection, sunDirection, apparentScaleFactor);
      let moon = calculateMoon(
        camera.position,
        rayDirection,
        globe.moonPosition * globe.scaleFactor,
        globe.moonRadius * apparentScaleFactor / globe.scaleFactor,
        globe.sunPosition * globe.scaleFactor,
        globe.sunRadius / globe.scaleFactor,
        globe.earthRadius
      );

      let skyLuminance = dot(skyPerspective.inScattering, vec3f(0.2126, 0.7152, 0.0722));
      let starVisibility = exp(-skyLuminance / 0.015);
      let starLayer = stars * starVisibility;

      let coronaTint = mix(vec3f(0.85, 0.92, 1.0), vec3f(1.0), cameraEclipseVis);
      let eclipseGlowAttenuation = mix(0.18, 1.0, pow(cameraEclipseVis, 1.2)) * coronaTint;

      // 1. Background celestial layer (Sun disc + stars) is OCCLUDED by the solid Moon disc (moon.a)
      let occludedCelestial = mix(sun.disc + sun.glow * eclipseGlowAttenuation + starLayer, moon.rgb, moon.a);

      // 2. Solar glow / corona wraps around the dark Moon silhouette during totality!
      let transmittedCelestial = (occludedCelestial) * skyPerspective.transmittance;

      hdrColor += transmittedCelestial;
    }

    return vec4f(hdrColor, 1.0);
  }
`
