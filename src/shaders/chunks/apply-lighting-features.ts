export const declareLightingFeatures = /* wgsl */ `
  let surfaceNormal = normalize(fsInput.normal);
  // 1. Actual outward normal of the Earth at this world position!
  // For tiles this equals radialNormal; for 3D markers it tells us if the marker is on the day or night side of the globe.
  let planetUp = normalize(fsInput.worldPosition);
  let sunDir = normalize(globe.sunPosition);
  let scaledSunPos = globe.sunPosition * globe.scaleFactor;
  let scaledMoonPos = globe.moonPosition * globe.scaleFactor;

  // 2. Globe day/night factor based on location on Earth (not the marker's local face normal!)
  let planetSunDot = dot(planetUp, sunDir);
  let dayFactor = smoothstep(-0.16, 0.14, planetSunDot);

  let toMoon = scaledMoonPos - fsInput.worldPosition;
  let moonDir = normalize(toMoon);
  let planetMoonDot = dot(planetUp, moonDir);

  // 3. Local surface lighting (for 3D markers, shades the sphere; for tiles, equals planetSunDot)
  let surfaceSunDot = dot(surfaceNormal, sunDir);

  var finalHillshade = 1.0;
  var finalMoonHillshade = 1.0;
  let exposure = mix(1.2, 1.0, dayFactor);
  `

export const applyLightingFeatures = /* wgsl */ `
  var eclipseVisibility = 1.0;

  if(features.useSunLight == 1) {
    eclipseVisibility = getSphereEclipseFactor(
      fsInput.worldPosition,
      scaledSunPos,
      globe.sunRadius / globe.scaleFactor,
      scaledMoonPos,
      globe.moonRadius / globe.scaleFactor
    );

    // 1. Curve the penumbra falloff so partial & total eclipse contrast reads clearly
    let curvedEclipse = pow(eclipseVisibility, 1.8);
    let eclipseLight = mix(0.015, 1.0, curvedEclipse);

    // 2. Base sunlight + hillshade + eclipse attenuation
    let wrapDiffuse = clamp((surfaceSunDot + 0.15) / 1.15, 0.0, 1.0);
    let sunIntensity = mix(0.45, 1.2, pow(wrapDiffuse, 0.75)) * finalHillshade * eclipseLight;

    // 3. Subtle twilight/sunset tint both at the day/night terminator AND inside the eclipse umbra
    let horizonGlow = exp(-pow((surfaceSunDot + 0.02) * 10.5, 2.0));
    let eclipseTwilight = (1.0 - eclipseVisibility) * smoothstep(0.0, 0.25, eclipseVisibility) * 2.5;
    let subtleTint = mix(vec3f(1.0), colors.sunset, clamp(horizonGlow * 0.45 + eclipseTwilight * 0.35, 0.0, 1.0));

    // 4. Phase-dependent directional Moonlight

    // Moon phase fraction [0.0 = New Moon, 1.0 = Full Moon]
    let moonPhase = clamp(dot(normalize(scaledMoonPos), normalize(scaledSunPos)) * -0.5 + 0.5, 0.0, 1.0);
    // Opposition surge: Full Moon is dramatically brighter than Quarter Moon
    let phaseBrightness = pow(moonPhase, 1.6);

    // Dim moonlight if the Moon itself is in Earth's shadow (lunar eclipse)
    let moonEclipseVis = getSphereEclipseFactor(
      scaledMoonPos,
      scaledSunPos,
      globe.sunRadius / globe.scaleFactor,
      vec3f(0.0, 0.0, 0.0),
      globe.earthRadius
    );

    // Soft wrap diffuse & terrain slope shading from the Moon
    let moonWrap = clamp((planetMoonDot + 0.1) / 1.1, 0.0, 1.0);
    let moonHorizonFade = smoothstep(-0.1, 0.12, planetMoonDot);

    // Cool silvery-blue moonlight contribution (tune 0.18 for desired max Full Moon brightness)
    let moonTint = vec3f(0.55, 0.68, 0.92);
    let moonLight = outputColor.rgb * moonTint * (moonWrap * moonHorizonFade * finalMoonHillshade * phaseBrightness * moonEclipseVis * 0.18);

    // 5. Combine starlight base ambient + directional moonlight on the night side
    let baseNightAmbient = outputColor.rgb * colors.nightTint + colors.nightBase;
    let totalNight = baseNightAmbient + moonLight * (1.0 - dayFactor);

    let eclipseFloor = totalNight * mix(0.35, 1.15, curvedEclipse);
    let dayLit = max(outputColor.rgb * sunIntensity * subtleTint, eclipseFloor);

    // Smoothly blend night lighting (ambient + moonlight) into day lighting
    outputColor.rgb = mix(totalNight, dayLit, dayFactor);
  }

  if(features.useFog == 1) {
    let fogIntensity = mix(globe.nightFogIntensity, globe.dayFogIntensity, dayFactor);

    // Attenuate atmospheric in-scattering inside the Moon's shadow cone so haze doesn't wash out the eclipse!
    let eclipseHazeFactor = mix(0.15, 1.0, pow(eclipseVisibility, 1.5));

    // Blend transmittance toward 1.0 (less attenuation) and scale down inScattering
    let terrainTransmittance = mix(vec3f(1.0), fsInput.aerialTransmittance, fogIntensity);
    let terrainInScattering = fsInput.aerialInScattering * fogIntensity * eclipseHazeFactor;

    outputColor.rgb = outputColor.rgb * terrainTransmittance + terrainInScattering;
  }
  `
