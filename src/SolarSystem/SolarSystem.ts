import { LitMesh, Mesh, Object3D, SphereGeometry, Vec3 } from 'gpu-curtains'
import TerraFirma from '../TerraFirma.js'
import { EARTH_RADIUS, MOON_RADIUS } from '../config/constants.js'
import { getSphereEclipseFactor } from '../shaders/chunks/get-sphere-eclipse-factor.js'

export default class SolarSystem {
  terraFirma: TerraFirma
  renderer: TerraFirma['renderer']

  geometry: SphereGeometry

  sun: Object3D
  // earthImposter: LitMesh
  moon: Object3D

  scaleFactor: number

  constructor(terraFirma: TerraFirma, options = { scaleFactor: 1 }) {
    this.terraFirma = terraFirma
    this.renderer = this.terraFirma.renderer

    this.geometry = new SphereGeometry()

    this.sun = new Object3D()

    this.scaleFactor = options.scaleFactor

    //     this.moon = new LitMesh(this.renderer, {
    //       label: 'Moon',
    //       geometry: this.geometry,
    //       depthCompare: 'greater',
    //       bindings: [this.terraFirma.bindings.globe, this.terraFirma.bindings.colors, this.terraFirma.bindings.features],
    //       material: {
    //         shading: 'Unlit',
    //         color: new Vec3(1),
    //         fragmentChunks: {
    //           additionalHead: `
    //             ${getSphereEclipseFactor}
    //           `,
    //           additionalContribution: `
    //             let lunarEclipseVisibility = getSphereEclipseFactor(
    //               fsInput.worldPosition,
    //               globe.sunPosition * globe.scaleFactor,
    //               globe.sunRadius / globe.scaleFactor,
    //               vec3f(0.0, 0.0, 0.0), // Earth center
    //               globe.earthRadius
    //             );
    //
    //             // Blend from deep copper-red umbra tint during totality to neutral white in full sunlight
    //             let bloodMoonTint = vec3f(0.45, 0.09, 0.04);
    //             let eclipseTint = mix(bloodMoonTint, vec3f(1.0), pow(lunarEclipseVisibility, 0.65));
    //
    //             outputColor.rgb = outputColor.rgb * max(dot(fsInput.normal, normalize(globe.sunPosition)), 0.0) * eclipseTint;
    //           `,
    //         },
    //       },
    //     })
    //
    //     this.moon.scale.set(MOON_RADIUS / this.scaleFactor)
    this.moon = new Object3D()

    this.update(this.terraFirma.options.currentDate ?? this.terraFirma.config.currentDate)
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
  getRealTimeSunPositionECEF(position = new Vec3(), date = new Date(), scaleFactor = this.scaleFactor) {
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

  /**
   * Calculates real-time Moon position in Earth-Centered Earth-Fixed (ECEF) space
   * mapped to a standard Y-up 3D engine (like gpu-curtains).
   *
   * Coordinate Convention:
   * +Y = North Pole (90° N)
   * +Z = Prime Meridian at Equator (0° N, 0° E)
   * +X = 90° East at Equator (0° N, 90° E)
   */
  getRealTimeMoonPositionECEF(position = new Vec3(), date = new Date(), scaleFactor = this.scaleFactor) {
    const rad = Math.PI / 180

    // 1. Julian Date & Centuries since J2000.0
    const jd = date.getTime() / 86400000 + 2440587.5
    const T = (jd - 2451545.0) / 36525.0
    const T2 = T * T
    const T3 = T2 * T
    const T4 = T3 * T

    // 2. Fundamental Lunar & Solar Arguments (in degrees)
    // Moon's mean longitude
    const Lp = (218.3164477 + 481267.88123421 * T - 0.0015786 * T2 + T3 / 538841 - T4 / 65194000) % 360
    // Mean elongation of the Moon
    const D = (297.8501921 + 445267.1114034 * T - 0.0018819 * T2 + T3 / 545868 - T4 / 113065000) % 360
    // Sun's mean anomaly
    const M = (357.5291092 + 35999.0502909 * T - 0.0001536 * T2 + T3 / 24490000) % 360
    // Moon's mean anomaly
    const Mp = (134.9633964 + 477198.8675055 * T + 0.0087414 * T2 + T3 / 69699 - T4 / 14712000) % 360
    // Moon's argument of latitude (mean distance from ascending node)
    const F = (93.272095 + 483202.0175233 * T - 0.0036539 * T2 - T3 / 3526000 + T4 / 863310000) % 360

    const Drad = D * rad
    const Mrad = M * rad
    const Mprad = Mp * rad
    const Frad = F * rad

    // Eccentricity correction factor for terms containing M
    const E = 1 - 0.002516 * T - 0.0000074 * T2

    // 3. Principal Periodic Terms for Ecliptic Longitude (sumL in degrees)
    const sumL =
      6.288774 * Math.sin(Mprad) +
      1.274027 * Math.sin(2 * Drad - Mprad) +
      0.658314 * Math.sin(2 * Drad) +
      0.213618 * Math.sin(2 * Mprad) -
      0.185116 * E * Math.sin(Mrad) -
      0.114332 * Math.sin(2 * Frad) +
      0.058793 * Math.sin(2 * Drad - 2 * Mprad) +
      0.057066 * E * Math.sin(2 * Drad - Mrad - Mprad) +
      0.053322 * Math.sin(2 * Drad + Mprad) +
      0.045758 * E * Math.sin(2 * Drad - Mrad) -
      0.040923 * E * Math.sin(Mrad - Mprad) -
      0.03472 * Math.sin(Drad) -
      0.030383 * E * Math.sin(Mrad + Mprad) +
      0.015327 * Math.sin(2 * Drad - 2 * Frad) -
      0.012528 * Math.sin(Mprad + 2 * Frad) +
      0.01098 * Math.sin(Mprad - 2 * Frad) +
      0.010675 * Math.sin(4 * Drad - Mprad) +
      0.010034 * Math.sin(3 * Mprad)

    // 4. Principal Periodic Terms for Ecliptic Latitude (sumB in degrees)
    const sumB =
      5.128122 * Math.sin(Frad) +
      0.280602 * Math.sin(Mprad + Frad) +
      0.277693 * Math.sin(Mprad - Frad) +
      0.173237 * Math.sin(2 * Drad - Frad) +
      0.055413 * Math.sin(2 * Drad - Mprad + Frad) +
      0.046271 * Math.sin(2 * Drad - Mprad - Frad) +
      0.032573 * Math.sin(2 * Drad + Frad) +
      0.017198 * Math.sin(2 * Mprad + Frad) +
      0.009266 * Math.sin(2 * Drad + Mprad - Frad) +
      0.008823 * Math.sin(2 * Mprad - Frad)

    // 5. Principal Periodic Terms for Geocentric Distance (sumR in kilometers)
    const sumR =
      -20905.355 * Math.cos(Mprad) -
      3699.111 * Math.cos(2 * Drad - Mprad) -
      2955.968 * Math.cos(2 * Drad) -
      569.925 * Math.cos(2 * Mprad) +
      48.888 * E * Math.cos(Mrad) -
      3.149 * Math.cos(2 * Frad) +
      246.158 * Math.cos(2 * Drad - 2 * Mprad) -
      152.138 * E * Math.cos(2 * Drad - Mrad - Mprad) -
      170.733 * Math.cos(2 * Drad + Mprad) -
      204.586 * E * Math.cos(2 * Drad - Mrad) -
      129.62 * E * Math.cos(Mrad - Mprad) +
      108.743 * Math.cos(Drad) +
      104.755 * E * Math.cos(Mrad + Mprad) +
      79.661 * Math.cos(Mprad - 2 * Frad)

    // 6. Geocentric Ecliptic Spherical Coordinates
    const lambda = (Lp + sumL) * rad // Ecliptic longitude
    const beta = sumB * rad // Ecliptic latitude
    const distanceMeters = (385000.56 + sumR) * 1000 // Mean lunar distance ~385,000.56 km -> meters
    const r = distanceMeters / scaleFactor

    // 7. Obliquity of the Ecliptic (Earth's axial tilt)
    const obliquity = (23.439291 - 0.0130042 * T) * rad
    const cosObl = Math.cos(obliquity)
    const sinObl = Math.sin(obliquity)

    // Ecliptic Cartesian
    const cosBeta = Math.cos(beta)
    const xEcl = r * cosBeta * Math.cos(lambda)
    const yEcl = r * cosBeta * Math.sin(lambda)
    const zEcl = r * Math.sin(beta)

    // Convert Ecliptic -> Equatorial ECI (Astronomical Z-Up)
    const xECI = xEcl
    const yECI = yEcl * cosObl - zEcl * sinObl
    const zECI = yEcl * sinObl + zEcl * cosObl

    // 8. Rotate by Greenwich Mean Sidereal Time (GMST) to get ECEF
    const gmstDeg = 280.46061837 + 360.98564736629 * (jd - 2451545.0) + 0.000387933 * T2 - T3 / 38710000
    const theta = (gmstDeg % 360) * rad

    const cosT = Math.cos(theta)
    const sinT = Math.sin(theta)

    // ECEF in Astronomical Z-Up (X = Prime Meridian, Y = 90°E, Z = North Pole)
    const xECEF = xECI * cosT + yECI * sinT
    const yECEF = -xECI * sinT + yECI * cosT
    const zECEF = zECI

    // 9. Map to gpu-curtains Y-Up World Space (+Y = North, +Z = Prime Meridian, +X = 90°E)
    return position.set(yECEF, zECEF, xECEF)
  }

  update(date = new Date()) {
    this.getRealTimeSunPositionECEF(this.sun.position, date)
    this.getRealTimeMoonPositionECEF(this.moon.position, date)
  }

  destroy() {
    this.moon.remove()
  }
}
