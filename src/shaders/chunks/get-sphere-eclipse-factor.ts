export const getSphereEclipseFactor = /* wgsl */ `
  // Computes sunlight visibility factor [0.0 = total umbra, 1.0 = unoccluded sun]
  // All positions and radii must share the same world unit scale (e.g., meters or scaled units)
  fn getSphereEclipseFactor(
    worldPos: vec3f,
    sunPos: vec3f,
    sunRadius: f32,
    occluderPos: vec3f,
    occluderRadius: f32
  ) -> f32 {
    let toSun = sunPos - worldPos;
    let distToSun = length(toSun);
    let sunDir = toSun / distToSun;

    let toOccluder = occluderPos - worldPos;
    let forwardDist = dot(toOccluder, sunDir);

    // Occluder is behind the surface point (cannot cast a shadow toward the sun)
    if (forwardDist <= 0.0) {
      return 1.0;
    }

    let distToOccluder = length(toOccluder);

    // Angular radii of the Sun and the occluder as seen from worldPos
    let sunAngRadius = asin(clamp(sunRadius / distToSun, 0.0, 1.0));
    let occAngRadius = asin(clamp(occluderRadius / distToOccluder, 0.0, 1.0));

    // Angular separation between the centers of the Sun and the occluder
    let cosSep = clamp(dot(sunDir, toOccluder / distToOccluder), -1.0, 1.0);
    let sep = acos(cosSep);

    // 1. No overlap: outer edge of occluder does not touch the solar disk
    if (sep >= sunAngRadius + occAngRadius) {
      return 1.0;
    }

    // 2. Total eclipse (Umbra): occluder completely covers the solar disk
    if (occAngRadius > sunAngRadius && sep <= occAngRadius - sunAngRadius) {
      return 0.0;
    }

    // 3. Annular eclipse ("Ring of Fire"): occluder is smaller than the Sun and fully inside it
    if (sunAngRadius > occAngRadius && sep <= sunAngRadius - occAngRadius) {
      let areaRatio = (occAngRadius * occAngRadius) / (sunAngRadius * sunAngRadius);
      return clamp(1.0 - areaRatio, 0.0, 1.0);
    }

    // 4. Partial eclipse (Penumbra): exact circle-circle intersection area
    let r1 = sunAngRadius;
    let r2 = occAngRadius;
    let d = sep;

    let d1 = (d * d + r1 * r1 - r2 * r2) / (2.0 * d);
    let d2 = d - d1;

    let a1 = r1 * r1 * acos(clamp(d1 / r1, -1.0, 1.0)) - d1 * sqrt(max(0.0, r1 * r1 - d1 * d1));
    let a2 = r2 * r2 * acos(clamp(d2 / r2, -1.0, 1.0)) - d2 * sqrt(max(0.0, r2 * r2 - d2 * d2));

    let overlapArea = a1 + a2;
    let sunArea = 3.14159265 * r1 * r1;

    return clamp(1.0 - overlapArea / sunArea, 0.0, 1.0);
  }
  `
