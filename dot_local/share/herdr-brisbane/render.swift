// Native macOS Retina renderer for the Herdr j-brisbane panel.
// Zero external dependencies: uses CoreGraphics, CoreImage bloom, and ImageIO.
//
// Usage:
//   herdr-brisbane-render --w 312 --h 168 --scale 2 --alt <deg> \
//     --sun-x <px> --sun-y <px> --moon-alt <deg> --moon-x <px> --moon-y <px> \
//     --moon-phase <0..1> --moon-illum <0..1> --min <0..1440> --month <1..12> \
//     --cloud <0..1> --rain <0..1> --storm <0|1> --fog <0..1> --wind <kmh> \
//     --out-prefix </abs/path/prefix>
//
// Writes <out-prefix>-sky.png, <out-prefix>-city.png, <out-prefix>-bank.png
// and prints {"windows":[[x,y,"#rrggbb"],...]} to stdout.

import Foundation
import CoreGraphics
import CoreImage
import ImageIO
import UniformTypeIdentifiers

// MARK: - Math & Color

@inline(__always)
func clamp(_ v: Double, _ lo: Double = 0.0, _ hi: Double = 1.0) -> Double {
    v < lo ? lo : (v > hi ? hi : v)
}

@inline(__always)
func hash2(_ a: Int, _ b: Int = 0) -> Double {
    var h = (UInt32(truncatingIfNeeded: a) &* 374761393) &+ (UInt32(truncatingIfNeeded: b) &* 668265263)
    h = (h ^ (h >> 13)) &* 1274126177
    h = h ^ (h >> 16)
    return Double(h) / 4294967296.0
}

@inline(__always)
func hash2f(_ a: Int32, _ b: Int32) -> Float {
    var h = (UInt32(bitPattern: a) &* 374761393) &+ (UInt32(bitPattern: b) &* 668265263)
    h = (h ^ (h >> 13)) &* 1274126177
    h = h ^ (h >> 16)
    return Float(h) * (1.0 / 4294967296.0)
}

@inline(__always)
func noise2(_ x: Float, _ y: Float) -> Float {
    let xi = Int32(floor(x))
    let yi = Int32(floor(y))
    let fx = x - Float(xi)
    let fy = y - Float(yi)
    let xf = fx * fx * fx * (fx * (fx * 6 - 15) + 10)
    let yf = fy * fy * fy * (fy * (fy * 6 - 15) + 10)
    let a = hash2f(xi, yi)
    let b = hash2f(xi &+ 1, yi)
    let c = hash2f(xi, yi &+ 1)
    let d = hash2f(xi &+ 1, yi &+ 1)
    return a + (b - a) * xf + (c - a) * yf + (a - b - c + d) * xf * yf
}

@inline(__always)
func fbm(_ x: Float, _ y: Float, _ oct: Int = 4) -> Float {
    var sum: Float = 0
    var amp: Float = 0.5
    var norm: Float = 0
    var fx = x
    var fy = y
    for _ in 0..<oct {
        sum += amp * noise2(fx, fy)
        norm += amp
        // Slight rotation reduces axis-aligned grid artifacts in clouds.
        let nx = fx * 1.62 - fy * 1.24
        let ny = fx * 1.24 + fy * 1.62
        fx = nx
        fy = ny
        amp *= 0.5
    }
    return sum / norm
}

struct RGB {
    var r: Double
    var g: Double
    var b: Double

    static func hex(_ s: String) -> RGB {
        let clean = s.hasPrefix("#") ? String(s.dropFirst()) : s
        let v = UInt32(clean, radix: 16) ?? 0
        return RGB(
            r: Double((v >> 16) & 255),
            g: Double((v >> 8) & 255),
            b: Double(v & 255)
        )
    }

    var hexString: String {
        let ri = Int(round(clamp(r, 0, 255)))
        let gi = Int(round(clamp(g, 0, 255)))
        let bi = Int(round(clamp(b, 0, 255)))
        return String(format: "#%02x%02x%02x", ri, gi, bi)
    }

    func cg(_ alpha: Double = 1.0) -> CGColor {
        CGColor(
            srgbRed: CGFloat(clamp(r / 255.0)),
            green: CGFloat(clamp(g / 255.0)),
            blue: CGFloat(clamp(b / 255.0)),
            alpha: CGFloat(clamp(alpha))
        )
    }

    func scaled(_ m: RGB) -> RGB {
        RGB(r: r * m.r, g: g * m.g, b: b * m.b)
    }
}

@inline(__always)
func mixRGB(_ a: RGB, _ b: RGB, _ t: Double) -> RGB {
    RGB(r: a.r + (b.r - a.r) * t, g: a.g + (b.g - a.g) * t, b: a.b + (b.b - a.b) * t)
}

@inline(__always)
func srgbToLin(_ v: Double) -> Double {
    let x = clamp(v / 255.0)
    return x <= 0.04045 ? x / 12.92 : pow((x + 0.055) / 1.055, 2.4)
}

@inline(__always)
func linToSrgb(_ x: Double) -> Double {
    let c = clamp(x)
    return 255.0 * (c <= 0.0031308 ? c * 12.92 : 1.055 * pow(c, 1.0 / 2.4) - 0.055)
}

func rgbToOklab(_ c: RGB) -> (Double, Double, Double) {
    let r = srgbToLin(c.r), g = srgbToLin(c.g), b = srgbToLin(c.b)
    let l = cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
    let m = cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
    let s = cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
    return (
        0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
    )
}

func oklabToRgb(_ lab: (Double, Double, Double)) -> RGB {
    let l_ = lab.0 + 0.3963377774 * lab.1 + 0.2158037573 * lab.2
    let m_ = lab.0 - 0.1055613458 * lab.1 - 0.0638541728 * lab.2
    let s_ = lab.0 - 0.0894841775 * lab.1 - 1.2914855480 * lab.2
    let l = l_ * l_ * l_, m = m_ * m_ * m_, s = s_ * s_ * s_
    return RGB(
        r: linToSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
        g: linToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
        b: linToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s)
    )
}

func mixOklab(_ a: RGB, _ b: RGB, _ t: Double) -> RGB {
    let u = clamp(t)
    let la = rgbToOklab(a), lb = rgbToOklab(b)
    return oklabToRgb((la.0 + (lb.0 - la.0) * u, la.1 + (lb.1 - la.1) * u, la.2 + (lb.2 - la.2) * u))
}

@inline(__always)
func clampByte(_ v: Double) -> UInt8 {
    if v <= 0 { return 0 }
    if v >= 255 { return 255 }
    return UInt8(v + 0.5)
}

@inline(__always)
func blendOver(_ buf: inout [UInt8], _ idx: Int, _ r: Double, _ g: Double, _ b: Double, _ a: Double) {
    if a <= 0.002 { return }
    let sa = a > 1.0 ? 1.0 : a
    let o = idx * 4
    let da = Double(buf[o + 3]) / 255.0
    if da <= 0.002 {
        buf[o] = clampByte(r * sa)
        buf[o + 1] = clampByte(g * sa)
        buf[o + 2] = clampByte(b * sa)
        buf[o + 3] = clampByte(sa * 255.0)
        return
    }
    let isa = 1.0 - sa
    // Premultiplied RGBA source-over blend
    buf[o] = clampByte(r * sa + Double(buf[o]) * isa)
    buf[o + 1] = clampByte(g * sa + Double(buf[o + 1]) * isa)
    buf[o + 2] = clampByte(b * sa + Double(buf[o + 2]) * isa)
    buf[o + 3] = clampByte((sa + da * isa) * 255.0)
}

// MARK: - Scene Parameters & Shared Geometry

struct Scene {
    var w: Int = 312
    var h: Int = 168
    var scale: Double = 2.0
    var alt: Double = 45.0
    var sunX: Double = 110.0
    var sunY: Double = 40.0
    var moonAlt: Double = -20.0
    var moonX: Double = 80.0
    var moonY: Double = 40.0
    var moonPhase: Double = 0.5
    var moonIllum: Double = 0.0
    var min: Double = 720.0
    var month: Int = 12
    var cloud: Double = 0.3
    var rain: Double = 0.0
    var storm: Bool = false
    var fog: Double = 0.0
    var wind: Double = 10.0
    var outPrefix: String = "/tmp/brisbane"

    var pw: Int { Int((Double(w) * scale).rounded()) }
    var ph: Int { Int((Double(h) * scale).rounded()) }
    var wy: Double { clamp(Double(h) * 0.68, 66.0, 178.0).rounded() }
    var ox: Double { (Double(w - 312) * 0.5).rounded() }
}

func parseArgs() -> Scene {
    var s = Scene()
    let args = CommandLine.arguments
    var i = 1
    while i + 1 < args.count {
        let key = args[i]
        let val = args[i + 1]
        i += 2
        switch key {
        case "--w": s.w = max(80, min(640, Int(Double(val) ?? 312)))
        case "--h": s.h = max(60, min(320, Int(Double(val) ?? 168)))
        case "--scale": s.scale = clamp(Double(val) ?? 2.0, 1.0, 3.0)
        case "--alt": s.alt = Double(val) ?? 45.0
        case "--sun-x": s.sunX = Double(val) ?? 110.0
        case "--sun-y": s.sunY = Double(val) ?? 40.0
        case "--moon-alt": s.moonAlt = Double(val) ?? -20.0
        case "--moon-x": s.moonX = Double(val) ?? 80.0
        case "--moon-y": s.moonY = Double(val) ?? 40.0
        case "--moon-phase": s.moonPhase = Double(val) ?? 0.5
        case "--moon-illum": s.moonIllum = clamp(Double(val) ?? 0.0)
        case "--min": s.min = Double(val) ?? 720.0
        case "--month": s.month = max(1, min(12, Int(Double(val) ?? 12)))
        case "--cloud": s.cloud = clamp(Double(val) ?? 0.3)
        case "--rain": s.rain = clamp(Double(val) ?? 0.0)
        case "--storm": s.storm = val == "1" || val == "true"
        case "--fog": s.fog = clamp(Double(val) ?? 0.0)
        case "--wind": s.wind = max(0.0, Double(val) ?? 10.0)
        case "--out-prefix": s.outPrefix = val
        default: break
        }
    }
    return s
}

struct BridgeSpec {
    static let left = 132.0
    static let t1 = 168.0
    static let t2 = 274.0
    static let right = 312.0
    static let deck = 16.0
    static let peak = 42.0
    static let mid = 14.0
}

func chord(_ x: Double) -> Double {
    let curve: (Double) -> Double = { u in u * u * 0.58 + u * 0.42 }
    if x < BridgeSpec.t1 {
        return 3.0 + (BridgeSpec.peak - 3.0) * curve(clamp((x - BridgeSpec.left) / (BridgeSpec.t1 - BridgeSpec.left)))
    }
    if x > BridgeSpec.t2 {
        return 3.0 + (BridgeSpec.peak - 3.0) * curve(clamp((BridgeSpec.right - x) / (BridgeSpec.right - BridgeSpec.t2)))
    }
    let d = min(x - BridgeSpec.t1, BridgeSpec.t2 - x)
    let arm = 38.0
    return d >= arm ? BridgeSpec.mid : BridgeSpec.mid + (BridgeSpec.peak - BridgeSpec.mid) * curve(1.0 - d / arm)
}

func blossomPalette(_ month: Int) -> (RGB, RGB, RGB) {
    if month == 10 || month == 11 {
        return (RGB.hex("#593798"), RGB.hex("#8a62d0"), RGB.hex("#c4a6f5")) // jacaranda
    }
    if month == 12 || month == 1 {
        return (RGB.hex("#9e2217"), RGB.hex("#de4126"), RGB.hex("#ff884d")) // poinciana
    }
    if month >= 6 && month <= 8 {
        return (RGB.hex("#857016"), RGB.hex("#cfa826"), RGB.hex("#f9df60")) // wattle
    }
    return (RGB.hex("#1f4d2d"), RGB.hex("#3a7a42"), RGB.hex("#6fb057"))
}

// MARK: - Lighting

struct Lighting {
    var stops: [RGB]
    var light: RGB
    var day: Double
    var gloom: Double
    var lamps: Double
    var haze: RGB
}

let skyKeyframes: [(Double, [RGB])] = [
    (-18.0, ["#040814", "#091229", "#121f42", "#1e3058", "#32456e"].map(RGB.hex)),
    (-10.0, ["#0a1026", "#181d46", "#352d63", "#5f4070", "#955779"].map(RGB.hex)),
    (-4.5, ["#16204c", "#3c3272", "#834778", "#d26973", "#f8a172"].map(RGB.hex)),
    (0.0, ["#223b72", "#595790", "#b8748a", "#f4986a", "#ffd184"].map(RGB.hex)),
    (5.0, ["#2a5ea8", "#588ec5", "#9fb8d4", "#f0cca4", "#ffe4a8"].map(RGB.hex)),
    (14.0, ["#1e5eb6", "#3d8ad6", "#74b7e8", "#b4dbf2", "#e4f0e8"].map(RGB.hex)),
    (40.0, ["#1755b0", "#2f80d6", "#5eadec", "#9ad2f6", "#cdecfb"].map(RGB.hex)),
]

let lightKeyframes: [(Double, RGB)] = [
    (-18.0, RGB(r: 0.21, g: 0.24, b: 0.42)),
    (-9.0, RGB(r: 0.28, g: 0.29, b: 0.48)),
    (-4.0, RGB(r: 0.50, g: 0.41, b: 0.58)),
    (0.0, RGB(r: 0.80, g: 0.62, b: 0.63)),
    (5.0, RGB(r: 0.99, g: 0.86, b: 0.74)),
    (14.0, RGB(r: 1.02, g: 0.99, b: 0.94)),
    (40.0, RGB(r: 1.03, g: 1.03, b: 1.02)),
]

func computeLighting(_ s: Scene) -> Lighting {
    let day = clamp((s.alt + 9.0) / 16.0)
    let gloom = clamp(max((s.cloud - 0.38) * 1.45, s.rain * 0.92, s.storm ? 1.0 : 0.0))

    var rawStops = skyKeyframes.last!.1
    if s.alt <= skyKeyframes[0].0 {
        rawStops = skyKeyframes[0].1
    } else {
        for i in 1..<skyKeyframes.count {
            if s.alt <= skyKeyframes[i].0 {
                let t = (s.alt - skyKeyframes[i - 1].0) / (skyKeyframes[i].0 - skyKeyframes[i - 1].0)
                rawStops = zip(skyKeyframes[i - 1].1, skyKeyframes[i].1).map { mixOklab($0, $1, t) }
                break
            }
        }
    }

    let grey = s.storm
        ? ["#141e28", "#202e3a", "#30414a", "#4b5b60", "#768580"].map(RGB.hex)
        : ["#56697c", "#6d8091", "#8899a8", "#a4b2bc", "#c3cccf"].map(RGB.hex)
    let lum = s.storm ? 0.27 + day * 0.73 : 0.14 + day * 0.86
    let nightCast = (0.84, 0.92, 1.28)
    let stops = (0..<5).map { i -> RGB in
        let nf = day < 0.5 ? (1.0 - day * 2.0) : 0.0
        let g = RGB(
            r: grey[i].r * lum * (1.0 + (nightCast.0 - 1.0) * nf),
            g: grey[i].g * lum * (1.0 + (nightCast.1 - 1.0) * nf),
            b: grey[i].b * lum * (1.0 + (nightCast.2 - 1.0) * nf)
        )
        return mixOklab(rawStops[i], g, gloom * (s.storm ? 0.92 : 0.84))
    }

    var light = lightKeyframes.last!.1
    if s.alt <= lightKeyframes[0].0 {
        light = lightKeyframes[0].1
    } else {
        for i in 1..<lightKeyframes.count {
            if s.alt <= lightKeyframes[i].0 {
                let t = (s.alt - lightKeyframes[i - 1].0) / (lightKeyframes[i].0 - lightKeyframes[i - 1].0)
                light = mixRGB(lightKeyframes[i - 1].1, lightKeyframes[i].1, t)
                break
            }
        }
    }
    let flat = (light.r + light.g + light.b) / 3.0
    light = mixRGB(light, RGB(r: flat * 0.86, g: flat * 0.91, b: flat * 0.98), gloom * 0.78)
    if s.storm { light = RGB(r: light.r * 0.70, g: light.g * 0.71, b: light.b * 0.74) }

    let lamps = clamp(max((3.5 - s.alt) / 7.5, s.storm ? 0.86 : 0.0, (gloom - 0.72) * 1.3 * (s.alt < 12.0 ? 1.0 : 0.0)))
    return Lighting(stops: stops, light: light, day: day, gloom: gloom, lamps: lamps, haze: stops[4])
}

// MARK: - Layer 1: Sky (OKLab gradient, Mie scatter, Beer-Lambert volumetric clouds, stars/Crux, moon/sun)

let cruxOffsets: [(Double, Double, Double)] = [
    (0, 0, 1.35),    // Acrux
    (0, 14, 1.15),   // Gacrux
    (-6, 6, 1.12),   // Mimosa
    (6, 5, 0.88),    // Imai
    (3, 9, 0.50),    // Ginan
    (-20, 13, 1.28), // Alpha Cen
    (-13, 11, 1.08), // Beta Cen
]

func renderSky(_ s: Scene, _ L: Lighting) -> [UInt8] {
    let pw = s.pw
    let ph = s.ph
    let sc = s.scale
    let wy = s.wy * sc
    var buf = [UInt8](repeating: 0, count: pw * ph * 4)

    // 256-entry OKLab vertical ramp for zero banding.
    let rampN = 256
    var ramp = [RGB](repeating: L.stops[0], count: rampN + 1)
    for i in 0...rampN {
        let p = (Double(i) / Double(rampN)) * 4.0
        let k = min(3, Int(floor(p)))
        ramp[i] = mixOklab(L.stops[k], L.stops[k + 1], p - Double(k))
    }

    let clear = 1.0 - L.gloom
    let sunUp = s.alt > -6.5 && clear > 0.03
    let isWarm = s.alt > -11.0 && s.alt < 12.0
    let sunX = s.sunX * sc
    let sunY = s.sunY * sc
    let moonX = s.moonX * sc
    let moonY = s.moonY * sc
    let glowC = s.alt < 7.0 ? RGB.hex("#ffd48e") : RGB.hex("#fffce8")
    let cityGlow = RGB.hex("#e89858")
    let starVis = clamp((-s.alt - 4.0) / 8.5) * clamp(1.05 - s.cloud * 1.18)

    // Precompute sky gradient + Mie scattering + subtle Milky Way + CBD glow.
    let invSunW = 1.0 / (Double(pw) * 0.42)
    let invSunH = 1.0 / (max(1.0, wy) * 0.65)
    let skyMaxY = min(ph - 1, Int(wy + 5.0 * sc))
    for y in 0...skyMaxY {
        let fy = clamp(Double(y) / max(1.0, wy))
        let base = ramp[Int((fy * Double(rampN)).rounded())]
        let dyS = (Double(y) - sunY) * invSunH
        let sunYExp = sunUp ? exp(-dyS * dyS * 1.4) * (isWarm ? 0.50 : 0.25) * clear : 0.0
        let bandY = (sunUp && isWarm) ? pow(fy, 3.0) * 0.36 * clear : 0.0
        let cityY = (1.0 - L.day) * (s.storm ? 0.14 : 0.24) * pow(fy, 2.5)
        let rowOff = y * pw

        for x in 0..<pw {
            var c = base
            if sunUp {
                let dxS = (Double(x) - sunX) * invSunW
                let dx2 = dxS * dxS
                let scA = exp(-dx2 * 1.4) * sunYExp
                if scA > 0.002 {
                    c = mixRGB(c, glowC, scA)
                }
                if bandY > 0.002 {
                    c = mixRGB(c, glowC, exp(-dx2 * 0.85) * bandY)
                }
            }
            if cityY > 0.002 {
                let dxC = (Double(x) - Double(pw) * 0.40) * invSunW
                c = mixRGB(c, cityGlow, cityY * exp(-dxC * dxC * 1.25))
            }
            // Faint diagonal Milky Way band on clear dark nights.
            if starVis > 0.3 && y < Int(wy * 0.82) {
                let u = Double(x) / Double(pw)
                let v = Double(y) / max(1.0, wy)
                let band = (u - 0.12) * 0.8 - v
                let mw = exp(-band * band * 24.0) * clamp(1.0 - v * 1.15)
                if mw > 0.05 {
                    let n = Double(fbm(Float(x) / Float(28.0 * sc), Float(y) / Float(28.0 * sc), 3))
                    let strength = mw * clamp((n - 0.36) * 1.5) * 0.14 * starVis
                    c = RGB(r: c.r + 145.0 * strength, g: c.g + 165.0 * strength, b: c.b + 220.0 * strength)
                }
            }
            // Triangular micro-dither removes 8-bit banding.
            let n = (hash2(x, y) - hash2(x + 97, y + 53)) * 0.8
            let o = (rowOff + x) * 4
            buf[o] = clampByte(c.r + n)
            buf[o + 1] = clampByte(c.g + n)
            buf[o + 2] = clampByte(c.b + n)
            buf[o + 3] = 255
        }
    }

    // Subtle high-altitude stars + Crux / Pointers BEFORE mid-level clouds so clouds naturally occlude them.
    if starVis > 0.04 {
        let warmS = RGB.hex("#ffefd0"), midS = RGB.hex("#f0f5ff"), coolS = RGB.hex("#c6d8ff")
        let addDisc: (Double, Double, Double, RGB, Double) -> Void = { cx, cy, r, col, alpha in
            if alpha <= 0.01 { return }
            let x0 = max(0, Int(floor(cx - r - 1)))
            let y0 = max(0, Int(floor(cy - r - 1)))
            let x1 = min(pw - 1, Int(ceil(cx + r + 1)))
            let y1 = min(ph - 1, Int(ceil(cy + r + 1)))
            for yy in y0...y1 {
                for xx in x0...x1 {
                    let d = hypot(Double(xx) + 0.5 - cx, Double(yy) + 0.5 - cy)
                    let cov = clamp(r + 0.5 - d)
                    if cov > 0 { blendOver(&buf, yy * pw + xx, col.r, col.g, col.b, alpha * cov) }
                }
            }
        }
        let addGlow: (Double, Double, Double, RGB, Double, Double) -> Void = { cx, cy, r, col, alpha, p in
            if alpha <= 0.005 { return }
            let x0 = max(0, Int(floor(cx - r)))
            let y0 = max(0, Int(floor(cy - r)))
            let x1 = min(pw - 1, Int(ceil(cx + r)))
            let y1 = min(ph - 1, Int(ceil(cy + r)))
            for yy in y0...y1 {
                for xx in x0...x1 {
                    let d = hypot(Double(xx) + 0.5 - cx, Double(yy) + 0.5 - cy) / r
                    if d < 1.0 {
                        let u = 1.0 - d
                        blendOver(&buf, yy * pw + xx, col.r, col.g, col.b, alpha * pow(u, p))
                    }
                }
            }
        }
        for i in 0..<140 {
            let sx = hash2(i, 211) * Double(pw)
            let sy = pow(hash2(i, 212), 1.3) * wy * 0.80
            let m = hash2(i, 213)
            let horizonFade = clamp(1.0 - sy / (wy * 0.82))
            let a = starVis * horizonFade * (0.24 + m * 0.68)
            let col = m > 0.78 ? warmS : (m > 0.44 ? midS : coolS)
            let r = (0.28 + m * 0.58) * sc * 0.65
            addDisc(sx, sy, r, col, a)
        }
        let cx0 = (s.ox + 266.0) * sc
        let cy0 = 24.0 * sc
        let haloS = RGB.hex("#d8e6ff")
        let whiteS = RGB.hex("#fafcff")
        for (dx, dy, mag) in cruxOffsets {
            let x = cx0 + dx * sc
            let y = cy0 + dy * sc
            addGlow(x, y, 3.2 * sc, haloS, starVis * mag * 0.34, 2.3)
            addDisc(x, y, (0.50 + mag * 0.40) * sc * 0.65, whiteS, starVis * min(1.0, mag))
        }
    }

    // Moon with smooth cosine terminator & subtle lunar maria (Southern Hemisphere: waxing lit on LEFT).
    if s.moonAlt > -2.0 && s.moonIllum > 0.02 {
        let vis = clamp(clear * 1.35) * (L.day > 0.6 ? 0.38 : 1.0)
        if vis > 0.06 {
            let rGlow1 = 36.0 * sc
            let rGlow2 = 15.0 * sc
            let x0g = max(0, Int(floor(moonX - rGlow1)))
            let y0g = max(0, Int(floor(moonY - rGlow1)))
            let x1g = min(pw - 1, Int(ceil(moonX + rGlow1)))
            let y1g = min(ph - 1, Int(ceil(moonY + rGlow1)))
            for yy in y0g...y1g {
                for xx in x0g...x1g {
                    let d = hypot(Double(xx) + 0.5 - moonX, Double(yy) + 0.5 - moonY)
                    if d < rGlow1 {
                        let u1 = 1.0 - d / rGlow1
                        blendOver(&buf, yy * pw + xx, 165, 195, 245, 0.24 * s.moonIllum * vis * pow(u1, 2.3))
                    }
                    if d < rGlow2 {
                        let u2 = 1.0 - d / rGlow2
                        blendOver(&buf, yy * pw + xx, 238, 244, 255, 0.26 * s.moonIllum * vis * u2 * u2)
                    }
                }
            }
            let R = 7.6 * sc
            let k = cos(s.moonPhase * 2.0 * Double.pi)
            let dCol = mixOklab(L.stops[1], RGB.hex("#405075"), 0.25)
            let mLo = RGB.hex("#cfd2de"), mHi = RGB.hex("#fdf9ec")
            let x0 = max(0, Int(floor(moonX - R - 2)))
            let y0 = max(0, Int(floor(moonY - R - 2)))
            let x1 = min(pw - 1, Int(ceil(moonX + R + 2)))
            let y1 = min(ph - 1, Int(ceil(moonY + R + 2)))
            for yy in y0...y1 {
                let dy = Double(yy) + 0.5 - moonY
                let half = sqrt(max(0.0, R * R - dy * dy))
                for xx in x0...x1 {
                    let dx = Double(xx) + 0.5 - moonX
                    let d = hypot(dx, dy)
                    let edge = clamp(R + 0.6 - d)
                    if edge <= 0 { continue }
                    let nz = sqrt(max(0.0, R * R - dx * dx - dy * dy)) / R
                    let u = s.moonPhase < 0.5 ? -dx : dx
                    let term = clamp((u - half * k) / (sc * 1.1) + 0.5)
                    let maria = Double(fbm(Float(dx / (R * 0.42) + 4.1), Float(dy / (R * 0.42) + 2.7), 4))
                    let lm = clamp(0.42 + (maria - 0.35) * 1.35) * (0.70 + 0.30 * nz)
                    let litCol = mixRGB(mLo, mHi, lm)
                    let col = mixRGB(dCol, litCol, term)
                    let alpha = edge * (term > 0.05 ? vis : vis * 0.40 * (1.0 - L.day))
                    blendOver(&buf, yy * pw + xx, col.r, col.g, col.b, alpha)
                }
            }
        }
    }

    // Sun luminous disc & multi-radius atmospheric corona.
    if s.alt > -3.5 && clear > 0.08 {
        let low = clamp(1.0 - s.alt / 12.0)
        let core = mixOklab(RGB.hex("#ffffff"), RGB.hex("#fff5c8"), low * 0.8)
        let rim = mixOklab(RGB.hex("#fff0b5"), RGB.hex("#ffa055"), low)
        let R = (6.8 + low * 2.5) * sc
        let gR1 = R * 6.5, gR2 = R * 2.8
        let x0g = max(0, Int(floor(sunX - gR1)))
        let y0g = max(0, Int(floor(sunY - gR1 / 1.1)))
        let x1g = min(pw - 1, Int(ceil(sunX + gR1)))
        let y1g = min(ph - 1, Int(ceil(sunY + gR1 / 1.1)))
        for yy in y0g...y1g {
            let dy = (Double(yy) + 0.5 - sunY) * 1.1
            for xx in x0g...x1g {
                let dx = Double(xx) + 0.5 - sunX
                let d = hypot(dx, dy)
                if d < gR1 {
                    let u1 = 1.0 - d / gR1
                    blendOver(&buf, yy * pw + xx, rim.r, rim.g, rim.b, 0.34 * clear * (0.5 + 0.5 * low) * pow(u1, 2.3))
                }
                if d < gR2 {
                    let u2 = 1.0 - d / gR2
                    blendOver(&buf, yy * pw + xx, core.r, core.g, core.b, 0.78 * clear * u2 * u2)
                }
            }
        }
        let x0 = max(0, Int(floor(sunX - R - 1)))
        let y0 = max(0, Int(floor(sunY - R - 1)))
        let x1 = min(pw - 1, Int(ceil(sunX + R + 1)))
        let y1 = min(ph - 1, Int(ceil(sunY + R + 1)))
        for yy in y0...y1 {
            for xx in x0...x1 {
                let d = hypot(Double(xx) + 0.5 - sunX, Double(yy) + 0.5 - sunY)
                let edge = clamp(R + 0.6 - d)
                if edge > 0 {
                    let c = mixRGB(core, rim, clamp(pow(d / R, 2.8)))
                    blendOver(&buf, yy * pw + xx, c.r, c.g, c.b, edge * (0.68 + 0.32 * clear))
                }
            }
        }
    }

    // Cloud Deck 1: High-altitude wind-sheared cirrus catching twilight peach/gold light.
    let cirrusVis = clamp(s.cloud * 1.45) * (1.0 - clamp((s.cloud - 0.88) * 4.0)) * (s.storm ? 0.14 : 0.78)
    if cirrusVis > 0.04 {
        let cLight = s.alt < 8.0 ? mixOklab(L.stops[4], RGB.hex("#ffe0b0"), 0.68) : mixOklab(L.stops[4], RGB.hex("#ffffff"), 0.86 * L.day + 0.12)
        let cShade = mixOklab(L.stops[2], cLight, 0.34)
        let maxY = Int(wy * 0.68)
        let invFX = Float(1.0 / (96.0 * sc))
        let invFY = Float(1.0 / (11.5 * sc))
        for y in 0..<maxY {
            let band = sin(clamp(Double(y) / max(1.0, Double(maxY))) * Double.pi)
            for x in 0..<pw {
                let fx = Float(x) * invFX + 2.3 + Float(y) * 0.0025
                let fy = Float(y) * invFY + 5.1
                let n1 = fbm(fx, fy, 4)
                let wisp = clamp((Double(n1) - 0.53) * 3.8)
                if wisp <= 0.01 { continue }
                let nUp = fbm(fx, fy - 0.24, 2)
                let litAmt = clamp(0.45 + Double(n1 - nUp) * 3.0)
                let col = mixRGB(cShade, cLight, litAmt)
                blendOver(&buf, y * pw + x, col.r, col.g, col.b, wisp * band * cirrusVis * 0.44)
            }
        }
    }

    // Cloud Deck 2: Full-Retina volumetric cumulus / storm cumulonimbus with 3-step Beer-Lambert light marching.
    if s.cloud > 0.16 {
        let heavy = clamp((s.cloud - 0.52) / 0.48)
        let isTw = s.alt > -8.0 && s.alt < 11.0
        let cTop = s.storm
            ? mixOklab(RGB.hex("#61737c"), RGB.hex("#8fa0a2"), L.day * 0.58)
            : isTw
                ? mixOklab(RGB.hex("#ffd8a8"), L.stops[4], 0.38)
                : mixOklab(RGB.hex("#ffffff"), L.stops[4], 0.12 + (1.0 - L.day) * 0.48)
        let cMid = mixOklab(cTop, s.storm ? RGB.hex("#34444e") : L.stops[2], s.storm ? 0.58 : (isTw ? 0.42 : 0.28 + heavy * 0.34))
        let cBot = mixOklab(cMid, s.storm ? RGB.hex("#141e27") : L.stops[1], s.storm ? 0.78 : 0.36 + heavy * 0.40)
        let rimCol = isTw ? RGB.hex("#ffe2ac") : RGB.hex("#ffffff")
        let alphaScale = s.storm ? 0.94 : (L.day > 0.2 ? 0.86 : 0.42)
        let bandTop = s.storm ? 0 : Int(wy * 0.12)
        let bandBot = Int(wy * (s.storm ? 0.78 : 0.67))
        let seedX: Float = s.storm ? 11.4 : 3.7
        let seedY: Float = s.storm ? 2.1 : 6.4
        let invFX = Float(1.0 / ((s.storm ? 76.0 : 58.0) * sc))
        let invFY = Float(1.0 / ((s.storm ? 27.0 : 21.0) * sc))
        let thresh: Double = s.storm ? 0.35 : (0.60 - heavy * 0.18)
        let contrast: Double = s.storm ? 2.7 : 4.4
        let spanY = max(1.0, Double(bandBot - bandTop))

        for y in bandTop..<bandBot {
            let fy = clamp(Double(y - bandTop) / spanY)
            let env = s.storm
                ? clamp(1.18 - fy * 0.42) * clamp(fy * 4.5 + 0.35)
                : pow(sin(fy * Double.pi), 0.72)
            let sunBias = clamp(1.0 - fy * 1.15)
            for x in 0..<pw {
                let fx = Float(x) * invFX + seedX
                let fyy = Float(y) * invFY + seedY
                let d0 = Double(fbm(fx, fyy, 5))
                let density = clamp((d0 - thresh) * contrast) * env
                if density <= 0.008 { continue }
                // 3-step Beer-Lambert directional transmittance toward sun.
                let dirX = Float((sunX - Double(x)) / Double(pw)) * 0.22
                let dirY: Float = -0.18
                var occ: Double = 0.0
                for step in 1...3 {
                    let st = Float(step) * 0.45
                    let ds = Double(fbm(fx + dirX * st, fyy + dirY * st, 2))
                    occ += max(0.0, ds - thresh) * (step == 1 ? 0.50 : (step == 2 ? 0.32 : 0.18))
                }
                let trans = exp(-occ * (s.storm ? 4.2 : 3.2))
                let litAmt = clamp(trans * 0.85 + sunBias * 0.28)
                var col = mixRGB(cBot, cMid, clamp(litAmt * 1.35))
                col = mixRGB(col, cTop, clamp((litAmt - 0.34) * 1.55))
                // Silver/gold forward-scattered rim on sunlit cloud edges.
                if !s.storm && s.alt > -5.5 && density > 0.06 && density < 0.58 && trans > 0.45 {
                    let rm = (0.58 - density) * (trans - 0.42) * 1.4
                    col = mixRGB(col, rimCol, clamp(rm, 0.0, 0.65))
                }
                blendOver(&buf, y * pw + x, col.r, col.g, col.b, density * alphaScale)
            }
        }
    }

    return buf
}

// MARK: - Helpers for CoreGraphics Top-Down Logical Context

func makeBufferAndContext(pw: Int, ph: Int, scale: Double) -> ([UInt8], CGContext) {
    let cs = CGColorSpace(name: CGColorSpace.sRGB)!
    let buf = [UInt8](repeating: 0, count: pw * ph * 4)
    let ctx = CGContext(
        data: nil,
        width: pw,
        height: ph,
        bitsPerComponent: 8,
        bytesPerRow: pw * 4,
        space: cs,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    )!
    // Flip into top-down logical coordinates (0..w, 0..h).
    ctx.translateBy(x: 0, y: CGFloat(ph))
    ctx.scaleBy(x: CGFloat(scale), y: CGFloat(-scale))
    return (buf, ctx)
}

func makeTopDownContext(pw: Int, ph: Int, scale: Double) -> CGContext {
    let cs = CGColorSpace(name: CGColorSpace.sRGB)!
    let ctx = CGContext(
        data: nil,
        width: pw,
        height: ph,
        bitsPerComponent: 8,
        bytesPerRow: pw * 4,
        space: cs,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    )!
    ctx.translateBy(x: 0, y: CGFloat(ph))
    ctx.scaleBy(x: CGFloat(scale), y: CGFloat(-scale))
    return ctx
}

func readBytes(from ctx: CGContext) -> [UInt8] {
    let pw = ctx.width, ph = ctx.height
    let bpr = ctx.bytesPerRow
    guard let ptr = ctx.data?.assumingMemoryBound(to: UInt8.self) else {
        return [UInt8](repeating: 0, count: pw * ph * 4)
    }
    var out = [UInt8](repeating: 0, count: pw * ph * 4)
    if bpr == pw * 4 {
        out.withUnsafeMutableBufferPointer { dst in
            dst.baseAddress!.update(from: ptr, count: pw * ph * 4)
        }
    } else {
        for y in 0..<ph {
            out.withUnsafeMutableBufferPointer { dst in
                (dst.baseAddress! + y * pw * 4).update(from: ptr + y * bpr, count: pw * 4)
            }
        }
    }
    return out
}

func strokeLine(_ ctx: CGContext, _ x0: Double, _ y0: Double, _ x1: Double, _ y1: Double, _ w: Double, _ col: CGColor) {
    ctx.saveGState()
    ctx.setStrokeColor(col)
    ctx.setLineWidth(CGFloat(w))
    ctx.setLineCap(.round)
    ctx.move(to: CGPoint(x: x0, y: y0))
    ctx.addLine(to: CGPoint(x: x1, y: y1))
    ctx.strokePath()
    ctx.restoreGState()
}

func fillLinearGradient(_ ctx: CGContext, rect: CGRect, from: CGColor, to: CGColor, start: CGPoint, end: CGPoint) {
    let cs = CGColorSpace(name: CGColorSpace.sRGB)!
    guard let grad = CGGradient(colorsSpace: cs, colors: [from, to] as CFArray, locations: [0.0, 1.0]) else { return }
    ctx.saveGState()
    ctx.clip(to: rect)
    ctx.drawLinearGradient(grad, start: start, end: end, options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
    ctx.restoreGState()
}

// MARK: - Layer 2: City, Bridge, Dual-Pass Metal CoreImage Bloom & Optical River

let warmLamps = ["#ffdc94", "#ffedc2", "#ffc468", "#fff5dc", "#c4e4ff"].map(RGB.hex)

struct WindowSpec {
    var x: Double
    var y: Double
    var color: String
}

struct TowerOpts {
    var c: String
    var d: String
    var g: String = "#3c698a"
    var far: Double = 0.08
    var busy: Double = 1.0
    var win: String = "grid"
    var ph: Double = 0.0
    var top: ((Double) -> Double)? = nil
}

func drawTower(
    _ ctx: CGContext,
    _ em: CGContext,
    _ s: Scene,
    _ L: Lighting,
    _ windows: inout [WindowSpec],
    x: Double,
    w: Double,
    h: Double,
    _ o: TowerOpts
) {
    let wy = s.wy
    let ox = s.ox
    let face = mixOklab(RGB.hex(o.c).scaled(L.light), L.haze, o.far)
    let side = mixOklab(RGB.hex(o.d).scaled(L.light), L.haze, o.far)
    let glass = mixOklab(mixOklab(RGB.hex(o.g).scaled(L.light), L.stops[2], 0.28 * L.day), L.haze, o.far)
    let sunLeft = s.sunX < ox + x + w * 0.5
    let split = sunLeft ? w * 0.68 : w * 0.32
    let seed = Int((x * 31.0 + w * 7.0).rounded())
    let late = clamp((s.min < 300 ? 0.14 : (s.min < 420 ? 0.34 : (s.min > 1320 ? 0.32 : 0.54))) * o.busy)
    let roofAt: (Double) -> Double = { u in o.top?(clamp(u)) ?? 0.0 }

    let path = CGMutablePath()
    let x0 = ox + x
    let steps = 16
    path.move(to: CGPoint(x: x0, y: wy))
    for i in 0...steps {
        let u = Double(i) / Double(steps)
        path.addLine(to: CGPoint(x: x0 + u * w, y: wy - h + roofAt(u)))
    }
    path.addLine(to: CGPoint(x: x0 + w, y: wy))
    path.closeSubpath()

    ctx.saveGState()
    ctx.addPath(path)
    ctx.clip()

    // Base facade with subtle vertical atmospheric gradient.
    let faceTop = mixOklab(face, L.haze, 0.10 * (1.0 - L.day * 0.3))
    let sideTop = mixOklab(side, L.haze, 0.10 * (1.0 - L.day * 0.3))
    let rectL = CGRect(x: x0, y: wy - h, width: split, height: h)
    let rectR = CGRect(x: x0 + split, y: wy - h, width: w - split, height: h)
    let leftRect = sunLeft ? rectL : rectR
    let rightRect = sunLeft ? rectR : rectL
    fillLinearGradient(ctx, rect: leftRect, from: faceTop.cg(), to: face.cg(), start: CGPoint(x: x0, y: wy - h), end: CGPoint(x: x0, y: wy))
    fillLinearGradient(ctx, rect: rightRect, from: sideTop.cg(), to: side.cg(), start: CGPoint(x: x0, y: wy - h), end: CGPoint(x: x0, y: wy))

    // Architectural windows / curtain-wall bands + interior lighting.
    let cellH = o.win == "bands" ? 2.6 : 2.3
    let cellW = o.win == "stripes" ? 1.8 : 2.1
    let rows = Int((h - 3.0) / cellH)
    let cols = Int((w - 1.6) / cellW)
    for row in 0..<rows {
        let yTop = wy - 2.6 - Double(row + 1) * cellH
        for col in 0..<cols {
            let wx = x0 + 0.8 + Double(col) * cellW
            let isShade = sunLeft ? (wx - x0 >= split) : (wx - x0 < split)
            let cut = roofAt((wx + 0.5 - x0) / w)
            if yTop < wy - h + cut + 1.4 { continue }

            var rect = CGRect(x: wx + 0.25, y: yTop + 0.4, width: cellW - 0.5, height: cellH - 0.75)
            if o.win == "bands" {
                rect = CGRect(x: wx, y: yTop + 0.55, width: cellW + 0.15, height: cellH - 1.0)
            } else if o.win == "stripes" {
                rect = CGRect(x: wx + 0.35, y: yTop + 0.1, width: cellW - 0.7, height: cellH - 0.15)
            } else if o.win == "wave" {
                let wv = sin(Double(row) * 0.55 + o.ph) * 0.38
                rect = CGRect(x: wx, y: yTop + 0.55 + wv, width: cellW + 0.1, height: cellH - 1.1)
            }

            let skyTint = L.stops[row > rows / 2 ? 3 : 2]
            var pane = mixRGB(glass, skyTint, 0.38 * L.day)
            if isShade { pane = mixRGB(pane, side, 0.36) }

            let cell = hash2(seed + col * 13 + (isShade ? 53 : 0), row * 17)
            let litAmt = late * L.lamps * (o.win == "grid" || o.win == "stripes" ? 1.0 : 0.74)
            if L.lamps > 0.06 && cell < litAmt {
                let lamp = warmLamps[Int(hash2(row, seed + col * 7) * Double(warmLamps.count))]
                let str = (0.58 + 0.40 * hash2(col, row + seed)) * (1.0 - o.far * 0.78)
                pane = mixOklab(pane, lamp, str)
                ctx.setFillColor(pane.cg())
                ctx.fill(rect)
                // Bright near-plane windows contribute subtly to optical bloom!
                if o.far < 0.2 && hash2(col + 31, row + seed) > 0.52 {
                    em.setFillColor(lamp.cg(str * 0.38 * L.lamps))
                    em.fill(rect)
                }
                if o.far < 0.25 && o.win != "bands" && hash2(col + 91, row + seed) > 0.88 {
                    windows.append(WindowSpec(x: Double(rect.midX), y: Double(rect.midY), color: lamp.hexString))
                }
            } else {
                if L.day > 0.45 && cell > 0.88 {
                    pane = mixRGB(pane, L.stops[4], 0.48)
                }
                ctx.setFillColor(pane.cg())
                ctx.fill(rect)
            }
        }
    }

    // Subtle sunlit vertical edge & parapet catchlight.
    let splitLine = x0 + split
    strokeLine(ctx, splitLine, wy - h, splitLine, wy, 0.4, L.stops[3].cg(0.18 * (1.0 - o.far)))
    ctx.restoreGState()

    // Crisp sunlit roofline rim.
    let rimPath = CGMutablePath()
    rimPath.move(to: CGPoint(x: x0, y: wy - h + roofAt(0.0)))
    for i in 1...steps {
        let u = Double(i) / Double(steps)
        rimPath.addLine(to: CGPoint(x: x0 + u * w, y: wy - h + roofAt(u)))
    }
    ctx.saveGState()
    ctx.addPath(rimPath)
    ctx.setStrokeColor(L.stops[3].cg(0.40 * (1.0 - o.far * 0.6)))
    ctx.setLineWidth(0.55)
    ctx.strokePath()
    ctx.restoreGState()
}

func compositeBloom(_ baseBuf: inout [UInt8], _ emCtx: CGContext, pw: Int, ph: Int) {
    let emBytes = readBytes(from: emCtx)
    // Skip CoreImage if emissive buffer is completely empty (e.g. bright clear noon).
    var anyLit = false
    var k = 3
    while k < emBytes.count {
        if emBytes[k] > 4 { anyLit = true; break }
        k += 16
    }
    if !anyLit { return }

    let cs = CGColorSpace(name: CGColorSpace.sRGB)!
    let provider = CGDataProvider(data: Data(emBytes) as CFData)!
    guard let cgEm = CGImage(
        width: pw, height: ph, bitsPerComponent: 8, bitsPerPixel: 32,
        bytesPerRow: pw * 4, space: cs,
        bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
        provider: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent
    ) else { return }

    let extent = CGRect(x: 0, y: 0, width: pw, height: ph)
    let ciIn = CIImage(cgImage: cgEm).clampedToExtent()
    let ciCore = ciIn.applyingFilter("CIGaussianBlur", parameters: [kCIInputRadiusKey: 3.2]).cropped(to: extent)
    let ciHalo = ciIn.applyingFilter("CIGaussianBlur", parameters: [kCIInputRadiusKey: 10.5]).cropped(to: extent)
    let ciCtx = CIContext(options: [.workingColorSpace: cs, .outputColorSpace: cs])

    var coreBuf = [UInt8](repeating: 0, count: pw * ph * 4)
    var haloBuf = [UInt8](repeating: 0, count: pw * ph * 4)
    ciCtx.render(ciCore, toBitmap: &coreBuf, rowBytes: pw * 4, bounds: extent, format: .RGBA8, colorSpace: cs)
    ciCtx.render(ciHalo, toBitmap: &haloBuf, rowBytes: pw * 4, bounds: extent, format: .RGBA8, colorSpace: cs)

    // Additive/screen composite so bloom glows cleanly over BOTH solid city and transparent sky.
    let count = pw * ph
    for i in 0..<count {
        let o = i * 4
        let er = Double(coreBuf[o]) * 0.68 + Double(haloBuf[o]) * 0.48
        let eg = Double(coreBuf[o + 1]) * 0.68 + Double(haloBuf[o + 1]) * 0.48
        let eb = Double(coreBuf[o + 2]) * 0.68 + Double(haloBuf[o + 2]) * 0.48
        let ea = Double(coreBuf[o + 3]) * 0.78 + Double(haloBuf[o + 3]) * 0.48
        if ea < 1.0 { continue }
        let br = Double(baseBuf[o])
        let bg = Double(baseBuf[o + 1])
        let bb = Double(baseBuf[o + 2])
        let ba = Double(baseBuf[o + 3])
        // Premultiplied additive glow.
        baseBuf[o] = clampByte(br + er)
        baseBuf[o + 1] = clampByte(bg + eg)
        baseBuf[o + 2] = clampByte(bb + eb)
        baseBuf[o + 3] = clampByte(max(ba, ba + ea * (1.0 - ba / 255.0)))
    }
}

func renderCity(_ s: Scene, _ L: Lighting, _ skyBuf: [UInt8]) -> ([UInt8], [WindowSpec]) {
    let pw = s.pw
    let ph = s.ph
    let sc = s.scale
    let wy = s.wy
    let ox = s.ox

    let ctx = makeTopDownContext(pw: pw, ph: ph, scale: sc)
    let em = makeTopDownContext(pw: pw, ph: ph, scale: sc)
    var windows: [WindowSpec] = []

    // 1. Mt Coot-tha & Taylor Range forested hills with vertical atmospheric haze.
    let hillFarTop = mixOklab(RGB.hex("#476961").scaled(L.light), L.haze, 0.58)
    let hillFarBot = mixOklab(RGB.hex("#34544c").scaled(L.light), L.haze, 0.42)
    let farPath = CGMutablePath()
    farPath.move(to: CGPoint(x: 0, y: wy))
    for px in stride(from: 0.0, through: Double(s.w), by: 2.0) {
        let lx = px - ox
        let hFar = 14.5 + 13.5 * exp(-pow((lx - 235.0) / 42.0, 2.0)) + 6.5 * exp(-pow((lx - 14.0) / 50.0, 2.0)) + 2.6 * Double(fbm(Float(lx * 0.045), 1.2, 3))
        farPath.addLine(to: CGPoint(x: px, y: wy - hFar))
    }
    farPath.addLine(to: CGPoint(x: Double(s.w), y: wy))
    farPath.closeSubpath()
    ctx.saveGState()
    ctx.addPath(farPath)
    ctx.clip()
    fillLinearGradient(ctx, rect: CGRect(x: 0, y: wy - 36, width: Double(s.w), height: 36), from: hillFarTop.cg(), to: hillFarBot.cg(), start: CGPoint(x: 0, y: wy - 34), end: CGPoint(x: 0, y: wy))
    ctx.restoreGState()

    // Mt Coot-tha summit TV transmission masts.
    let mastCol = mixOklab(hillFarTop, L.stops[0], 0.30).cg(0.95)
    for (mx, mh) in [(226.0, 12.0), (235.0, 15.0), (244.0, 11.0)] {
        strokeLine(ctx, ox + mx, wy - 18.0, ox + mx, wy - 25.0 - mh, 0.72, mastCol)
        if L.lamps > 0.14 {
            em.setFillColor(RGB.hex("#ff3838").cg(L.lamps * 0.9))
            em.fillEllipse(in: CGRect(x: ox + mx - 0.9, y: wy - 25.0 - mh - 0.9, width: 1.8, height: 1.8))
        }
    }

    let hillNearTop = mixOklab(RGB.hex("#3b5f49").scaled(L.light), L.haze, 0.36)
    let hillNearBot = mixOklab(RGB.hex("#254534").scaled(L.light), L.haze, 0.20)
    let nearPath = CGMutablePath()
    nearPath.move(to: CGPoint(x: 0, y: wy))
    for px in stride(from: 0.0, through: Double(s.w), by: 2.0) {
        let lx = px - ox
        let hNear = 8.5 + 4.5 * sin(lx * 0.055) + 3.0 * Double(fbm(Float(lx * 0.08), 4.7, 3))
        nearPath.addLine(to: CGPoint(x: px, y: wy - hNear))
    }
    nearPath.addLine(to: CGPoint(x: Double(s.w), y: wy))
    nearPath.closeSubpath()
    ctx.saveGState()
    ctx.addPath(nearPath)
    ctx.clip()
    fillLinearGradient(ctx, rect: CGRect(x: 0, y: wy - 22, width: Double(s.w), height: 22), from: hillNearTop.cg(), to: hillNearBot.cg(), start: CGPoint(x: 0, y: wy - 20), end: CGPoint(x: 0, y: wy))
    ctx.restoreGState()

    // 2. Background CBD silhouettes in soft haze.
    let bgCols = ["#9aaab8", "#b2a8a4", "#8fa2b0"]
    var lx = -16.0
    while lx < Double(s.w) + 24.0 {
        let wx = lx - ox
        let core = exp(-pow((wx - 115.0) / 68.0, 2.0))
        let h = 8.0 + core * 31.0 + hash2(Int(lx) + 400, 3) * (5.0 + core * 11.0)
        let w = 9.0 + hash2(Int(lx), 4) * 3.0
        drawTower(ctx, em, s, L, &windows, x: wx, w: w, h: h, TowerOpts(c: bgCols[abs(Int(lx)) % 3], d: "#687a8c", g: "#658298", far: 0.48, busy: 0.48, win: "grid"))
        lx += 10.5
    }

    // 3. Hero Brisbane Skyline (kept below y ≈ 50 for unobstructed weather HUD).
    // Queen's Wharf & The Star twin towers + elevated crescent Sky Deck.
    drawTower(ctx, em, s, L, &windows, x: 42, w: 11.5, h: 48, TowerOpts(c: "#cbb895", d: "#8e7b5c", g: "#587285", win: "bands", top: { u in 5.0 * pow(abs(u - 0.62), 1.3) * 1.4 }))
    drawTower(ctx, em, s, L, &windows, x: 57.5, w: 11.5, h: 44, TowerOpts(c: "#d4c29e", d: "#958262", g: "#587285", win: "bands", top: { u in 5.5 * pow(abs(u - 0.35), 1.3) * 1.4 }))
    let deckCol = RGB.hex("#f2e5c9").scaled(L.light)
    let deckDark = RGB.hex("#665944").scaled(L.light)
    let sdPath = CGMutablePath()
    sdPath.move(to: CGPoint(x: ox + 39.0, y: wy - 22.0))
    sdPath.addQuadCurve(to: CGPoint(x: ox + 72.5, y: wy - 22.0), control: CGPoint(x: ox + 55.8, y: wy - 23.6))
    sdPath.addLine(to: CGPoint(x: ox + 71.5, y: wy - 19.6))
    sdPath.addLine(to: CGPoint(x: ox + 40.0, y: wy - 19.6))
    sdPath.closeSubpath()
    ctx.addPath(sdPath)
    ctx.setFillColor(deckCol.cg())
    ctx.fillPath()
    ctx.setFillColor(deckDark.cg())
    ctx.fill(CGRect(x: ox + 40.0, y: wy - 19.6, width: 31.5, height: 1.3))
    if L.lamps > 0.14 {
        em.setFillColor(RGB.hex("#ffd686").cg(L.lamps * 0.85))
        em.fill(CGRect(x: ox + 40.5, y: wy - 22.4, width: 30.5, height: 0.9))
    }

    // 1 William St, Infinity, Skytower, The One, Soleil, Riparian Plaza, Aurora, Waterfront Place.
    drawTower(ctx, em, s, L, &windows, x: 73, w: 14, h: 53, TowerOpts(c: "#b88e58", d: "#755534", g: "#665445", busy: 1.25, win: "stripes", top: { u in max(0.0, (1.0 - u) * 11.5) }))
    drawTower(ctx, em, s, L, &windows, x: 91, w: 11.5, h: 52, TowerOpts(c: "#e0e9ed", d: "#94a8b6", g: "#4881a4", win: "wave", ph: 1.2, top: { u in (u < 0.14 || u > 0.86) ? 2.2 : 0.0 }))
    drawTower(ctx, em, s, L, &windows, x: 105.5, w: 14, h: 62, TowerOpts(c: "#f0f4f6", d: "#9eb0bd", g: "#4c84ab", win: "grid", top: { u in u < 0.2 ? 5.5 : (u < 0.38 ? 2.4 : (u < 0.7 ? 0.0 : 3.2)) }))
    if L.lamps > 0.14 {
        em.setFillColor(RGB.hex("#ff3e3e").cg(L.lamps * 0.95))
        em.fillEllipse(in: CGRect(x: ox + 112.9, y: wy - 63.8, width: 2.0, height: 2.0))
    }
    drawTower(ctx, em, s, L, &windows, x: 123, w: 11.5, h: 56, TowerOpts(c: "#89afc9", d: "#50748f", g: "#2f6084", win: "stripes", top: { u in u > 0.72 ? 3.5 : 0.0 }))
    drawTower(ctx, em, s, L, &windows, x: 137.5, w: 10, h: 50, TowerOpts(c: "#d0d6d9", d: "#8895a0", g: "#436e8a", win: "grid", top: { u in abs(u - 0.5) * 7.0 }))
    drawTower(ctx, em, s, L, &windows, x: 151, w: 13, h: 41, TowerOpts(c: "#c6d0d6", d: "#8193a2", g: "#5a8baa", win: "bands", top: { u in (u < 0.2 || u > 0.8) ? 3.2 : 0.0 }))
    strokeLine(ctx, ox + 157.5, wy - 41.0, ox + 157.5, wy - 54.0, 0.78, RGB.hex("#d3dce2").scaled(L.light).cg())
    if L.lamps > 0.14 {
        em.setFillColor(RGB.hex("#ff3e3e").cg(L.lamps * 0.9))
        em.fillEllipse(in: CGRect(x: ox + 156.6, y: wy - 55.2, width: 1.8, height: 1.8))
    }
    drawTower(ctx, em, s, L, &windows, x: 168, w: 10.5, h: 43, TowerOpts(c: "#b5c6cd", d: "#718b9a", g: "#3c7592", win: "wave", ph: 3.1, top: { u in u < 0.35 ? 2.4 : 0.0 }))
    drawTower(ctx, em, s, L, &windows, x: 181.5, w: 15.5, h: 34, TowerOpts(c: "#d8a898", d: "#9b7267", g: "#745960", win: "grid", top: { u in abs(u - 0.5) * 14.0 }))
    // Lower city & Howard Smith Wharves blocks behind bridge.
    drawTower(ctx, em, s, L, &windows, x: 202, w: 12, h: 23, TowerOpts(c: "#d4cec0", d: "#978f80", g: "#5a798e"))
    drawTower(ctx, em, s, L, &windows, x: 218, w: 13, h: 18, TowerOpts(c: "#bd8666", d: "#82553c", g: "#58504d"))
    drawTower(ctx, em, s, L, &windows, x: 235, w: 11, h: 21, TowerOpts(c: "#c5cfd3", d: "#84949e", g: "#517c95", win: "bands"))
    drawTower(ctx, em, s, L, &windows, x: 250, w: 14, h: 15, TowerOpts(c: "#b4775a", d: "#794a36", g: "#4a4341"))
    drawTower(ctx, em, s, L, &windows, x: 286, w: 13, h: 19, TowerOpts(c: "#d0cabd", d: "#938b7d", g: "#53768b"))

    // City Hall sandstone clock tower + copper spire + illuminated clock & colonnade.
    let sand = RGB.hex("#e8cf9b").scaled(L.light)
    let sandD = RGB.hex("#a88a55").scaled(L.light)
    let copper = RGB.hex("#699d89").scaled(L.light)
    ctx.setFillColor(sand.cg())
    ctx.fill(CGRect(x: ox + 89.5, y: wy - 22.0, width: 5.2, height: 22.0))
    ctx.setFillColor(sandD.cg())
    ctx.fill(CGRect(x: ox + 93.3, y: wy - 22.0, width: 1.4, height: 22.0))
    ctx.beginPath()
    ctx.move(to: CGPoint(x: ox + 90.0, y: wy - 22.0))
    ctx.addLine(to: CGPoint(x: ox + 92.1, y: wy - 27.2))
    ctx.addLine(to: CGPoint(x: ox + 94.2, y: wy - 22.0))
    ctx.closePath()
    ctx.setFillColor(copper.cg())
    ctx.fillPath()
    let clockCol = L.lamps > 0.2 ? RGB.hex("#ffea9e") : RGB.hex("#fcfaf2")
    ctx.setFillColor(clockCol.cg())
    ctx.fillEllipse(in: CGRect(x: ox + 90.6, y: wy - 20.3, width: 3.0, height: 3.0))
    if L.lamps > 0.2 {
        em.setFillColor(RGB.hex("#ffe288").cg(L.lamps * 0.75))
        em.fillEllipse(in: CGRect(x: ox + 90.4, y: wy - 20.5, width: 3.4, height: 3.4))
    }
    ctx.setFillColor(sand.cg())
    ctx.fill(CGRect(x: ox + 80.0, y: wy - 8.5, width: 24.0, height: 8.5))
    ctx.setFillColor(RGB.hex("#f9e8c4").scaled(L.light).cg())
    ctx.fill(CGRect(x: ox + 80.0, y: wy - 8.5, width: 24.0, height: 1.1))
    let archCol = L.lamps > 0.2 ? mixOklab(sandD, RGB.hex("#ffcf7a"), 0.74) : sandD
    for i in stride(from: 1.6, to: 23.0, by: 2.6) {
        let ar = CGRect(x: ox + 80.0 + i, y: wy - 6.4, width: 1.15, height: 5.2)
        ctx.setFillColor(archCol.cg())
        ctx.fill(ar)
        if L.lamps > 0.2 {
            em.setFillColor(RGB.hex("#ffcf7a").cg(L.lamps * 0.45))
            em.fill(ar)
        }
    }

    // 4. Wheel of Brisbane (dual concentric rims, 20 spokes, A-frame pylons, gondolas).
    let wcx = ox + 22.0, wcy = wy - 21.0, wr = 15.5
    let wLight = RGB.hex("#eef2f6").scaled(L.light).cg()
    let wDark = RGB.hex("#8ca0ad").scaled(L.light).cg(0.82)
    strokeLine(ctx, wcx, wcy, wcx - 7.5, wy, 1.15, wDark)
    strokeLine(ctx, wcx, wcy, wcx + 7.5, wy, 1.15, wDark)
    for k in 0..<20 {
        let a = Double(k) / 20.0 * 2.0 * Double.pi
        strokeLine(ctx, wcx, wcy, wcx + cos(a) * wr, wcy + sin(a) * wr, 0.38, wDark)
    }
    ctx.setStrokeColor(wLight)
    ctx.setLineWidth(0.95)
    ctx.strokeEllipse(in: CGRect(x: wcx - wr, y: wcy - wr, width: wr * 2, height: wr * 2))
    ctx.setStrokeColor(wDark)
    ctx.setLineWidth(0.45)
    ctx.strokeEllipse(in: CGRect(x: wcx - wr * 0.87, y: wcy - wr * 0.87, width: wr * 1.74, height: wr * 1.74))
    ctx.setFillColor(wLight)
    ctx.fillEllipse(in: CGRect(x: wcx - 1.4, y: wcy - 1.4, width: 2.8, height: 2.8))
    if L.lamps > 0.18 {
        em.setStrokeColor(RGB.hex("#78c8ff").cg(L.lamps * 0.55))
        em.setLineWidth(1.2)
        em.strokeEllipse(in: CGRect(x: wcx - wr, y: wcy - wr, width: wr * 2, height: wr * 2))
    }

    // 5. Far riverbank: lush Moreton Bay figs, curved palms, seawall, bollard lamps.
    let leafDark = RGB.hex("#1f4a2e").scaled(L.light)
    let leafMid = RGB.hex("#336b3c").scaled(L.light)
    let leafHi = RGB.hex("#559448").scaled(L.light)
    let bankPath = CGMutablePath()
    bankPath.move(to: CGPoint(x: 0, y: wy))
    for px in stride(from: 0.0, through: Double(s.w), by: 2.0) {
        let lx = px - ox
        let bump = 2.8 + 2.3 * Double(fbm(Float(lx * 0.14), 2.3, 3)) + ((lx < 40 || lx > 196) ? 1.8 * abs(sin(lx * 0.22)) : 0.0)
        bankPath.addLine(to: CGPoint(x: px, y: wy - bump))
    }
    bankPath.addLine(to: CGPoint(x: Double(s.w), y: wy))
    bankPath.closeSubpath()
    ctx.addPath(bankPath)
    ctx.setFillColor(leafDark.cg())
    ctx.fillPath()
    for px in stride(from: 0.0, to: Double(s.w), by: 4.0) {
        let r = 1.6 + hash2(Int(px), 91) * 2.1
        let cy = wy - 1.6 - hash2(Int(px), 92) * 2.0
        ctx.setFillColor((hash2(Int(px), 93) > 0.45 ? leafMid : leafHi).cg(0.86))
        ctx.fillEllipse(in: CGRect(x: px - r, y: cy - r, width: r * 2, height: r * 2))
    }
    let bark = RGB.hex("#694f37").scaled(L.light).cg()
    for (px, h) in [(37.0, 10.5), (71.0, 9.2), (77.0, 11.8), (204.0, 10.2), (220.0, 9.4)] {
        let bx = ox + px
        let tx = bx + (Int(px) & 1 == 1 ? 1.3 : -1.1)
        let ty = wy - h
        strokeLine(ctx, bx, wy, tx, ty, 0.85, bark)
        for f in 0..<5 {
            let ang = -Double.pi + (Double(f) / 4.0) * Double.pi
            strokeLine(ctx, tx, ty, tx + cos(ang) * 4.5, ty + sin(ang) * 1.8 + 1.5, 0.78, (f % 2 == 0 ? leafMid : leafHi).cg(0.95))
        }
    }
    ctx.setFillColor(RGB.hex("#826f56").scaled(L.light).cg())
    ctx.fill(CGRect(x: 0, y: wy - 1.2, width: Double(s.w), height: 1.5))
    ctx.setFillColor(RGB.hex("#ab9674").scaled(L.light).cg())
    ctx.fill(CGRect(x: 0, y: wy - 1.2, width: Double(s.w), height: 0.45))
    if L.lamps > 0.12 {
        for x in stride(from: 5.0, to: Double(s.w), by: 9.5) {
            ctx.setFillColor(RGB.hex("#fff2c4").cg(L.lamps))
            ctx.fillEllipse(in: CGRect(x: x - 0.65, y: wy - 1.8, width: 1.3, height: 1.3))
            em.setFillColor(RGB.hex("#ffd07a").cg(L.lamps * 0.9))
            em.fillEllipse(in: CGRect(x: x - 1.3, y: wy - 2.4, width: 2.6, height: 2.6))
        }
    }

    // 6. Dual-Depth 3D Story Bridge (architectural hero!).
    let deck = wy - BridgeSpec.deck
    let steelNear = RGB.hex("#9eaab4").scaled(L.light)
    let steelFar = RGB.hex("#596874").scaled(L.light)
    let darkSteel = RGB.hex("#46535e").scaled(L.light)
    let hiSteel = RGB.hex("#d2dce2").scaled(L.light)
    let stone = RGB.hex("#cbb898").scaled(L.light)
    let stoneD = RGB.hex("#86745b").scaled(L.light)

    // Beveled sandstone/concrete piers with shadow arch.
    for t in [BridgeSpec.t1, BridgeSpec.t2] {
        let px = ox + t
        ctx.setFillColor(stone.cg())
        ctx.fill(CGRect(x: px - 4.5, y: deck + 2.0, width: 9.0, height: wy - deck - 1.2))
        ctx.setFillColor(stoneD.cg())
        ctx.fill(CGRect(x: px + 0.8, y: deck + 2.0, width: 3.7, height: wy - deck - 1.2))
        ctx.setFillColor(stoneD.cg(0.75))
        ctx.fill(CGRect(x: px - 1.4, y: deck + 6.0, width: 2.8, height: wy - deck - 6.8))
        ctx.setFillColor(stoneD.cg())
        ctx.fill(CGRect(x: px - 5.4, y: wy - 1.5, width: 10.8, height: 2.0))
    }
    for x in stride(from: BridgeSpec.left - 14.0, through: BridgeSpec.left - 44.0, by: -13.0) {
        ctx.setFillColor(stoneD.cg())
        ctx.fill(CGRect(x: ox + x, y: deck + 1.8, width: 2.4, height: wy - deck - 1.5))
    }

    // Back recessed truss (slightly offset right for genuine 3D parallax!).
    var flip = false
    for x in stride(from: BridgeSpec.left + 2.0, through: BridgeSpec.right - 2.0, by: 9.0) {
        let xN = min(x + 9.0, BridgeSpec.right)
        let a = chord(x), b = chord(xN)
        strokeLine(ctx, ox + x + 1.4, deck, ox + x + 1.4, deck - a + 0.8, 0.55, steelFar.cg(0.55))
        if flip { strokeLine(ctx, ox + x + 1.4, deck, ox + xN + 1.4, deck - b + 0.8, 0.45, steelFar.cg(0.45)) }
        else { strokeLine(ctx, ox + x + 1.4, deck - a + 0.8, ox + xN + 1.4, deck, 0.45, steelFar.cg(0.45)) }
        flip.toggle()
    }

    // Crisp near-side cantilever truss web.
    flip = false
    for x in stride(from: BridgeSpec.left + 2.0, through: BridgeSpec.right - 2.0, by: 9.0) {
        let xN = min(x + 9.0, BridgeSpec.right)
        let a = chord(x), b = chord(xN)
        strokeLine(ctx, ox + x, deck, ox + x, deck - a, 0.72, darkSteel.cg(0.95))
        if flip { strokeLine(ctx, ox + x, deck, ox + xN, deck - b, 0.62, darkSteel.cg(0.90)) }
        else { strokeLine(ctx, ox + x, deck - a, ox + xN, deck, 0.62, darkSteel.cg(0.90)) }
        flip.toggle()
    }

    // Pier tower spires.
    for t in [BridgeSpec.t1, BridgeSpec.t2] {
        strokeLine(ctx, ox + t, deck - BridgeSpec.peak - 2.0, ox + t, deck + 2.4, 1.3, hiSteel.cg())
        strokeLine(ctx, ox + t + 1.1, deck - BridgeSpec.peak + 0.4, ox + t + 1.1, deck + 2.0, 0.75, darkSteel.cg())
    }

    // Smooth hollow-curved upper chord.
    let chordPath = CGMutablePath()
    chordPath.move(to: CGPoint(x: ox + BridgeSpec.left, y: deck - chord(BridgeSpec.left)))
    for x in stride(from: BridgeSpec.left + 1.0, through: BridgeSpec.right, by: 1.5) {
        chordPath.addLine(to: CGPoint(x: ox + x, y: deck - chord(x)))
    }
    ctx.saveGState()
    ctx.addPath(chordPath)
    ctx.setStrokeColor(steelNear.cg())
    ctx.setLineWidth(1.55)
    ctx.setLineCap(.round)
    ctx.strokePath()
    ctx.translateBy(x: 0, y: -0.55)
    ctx.addPath(chordPath)
    ctx.setStrokeColor(hiSteel.cg())
    ctx.setLineWidth(0.55)
    ctx.strokePath()
    ctx.restoreGState()

    // Under-deck curved haunches.
    for t in [BridgeSpec.t1, BridgeSpec.t2] {
        let haunch = CGMutablePath()
        haunch.move(to: CGPoint(x: ox + t - 26.0, y: deck + 1.4))
        haunch.addQuadCurve(to: CGPoint(x: ox + t - 4.0, y: deck + 6.2), control: CGPoint(x: ox + t - 12.0, y: deck + 2.6))
        haunch.move(to: CGPoint(x: ox + t + 26.0, y: deck + 1.4))
        haunch.addQuadCurve(to: CGPoint(x: ox + t + 4.0, y: deck + 6.2), control: CGPoint(x: ox + t + 12.0, y: deck + 2.6))
        ctx.addPath(haunch)
        ctx.setStrokeColor(darkSteel.cg())
        ctx.setLineWidth(0.95)
        ctx.strokePath()
    }

    // Continuous roadway deck & guardrail highlight.
    let deckLeft = max(0.0, ox + BridgeSpec.left - 50.0)
    ctx.setFillColor(hiSteel.cg())
    ctx.fill(CGRect(x: deckLeft, y: deck - 0.35, width: Double(s.w) - deckLeft, height: 1.9))
    ctx.setFillColor(darkSteel.cg())
    ctx.fill(CGRect(x: deckLeft, y: deck + 1.2, width: Double(s.w) - deckLeft, height: 1.2))

    // Luminous Story Bridge LEDs (Brisbane blue & gold; rich red & emerald in December!).
    if L.lamps > 0.14 {
        let pair = s.month == 12 ? [RGB.hex("#e83345"), RGB.hex("#1fd16f")] : [RGB.hex("#3b8cff"), RGB.hex("#ffca3a")]
        let litPair = pair.map { mixOklab($0, RGB.hex("#ffffff"), 0.22) }
        for x in stride(from: BridgeSpec.left, through: BridgeSpec.right, by: 2.0) {
            let idx = Int(floor(x / 18.0)) & 1
            let y = deck - chord(x)
            ctx.setFillColor(litPair[idx].cg(L.lamps * 0.95))
            ctx.fillEllipse(in: CGRect(x: ox + x - 0.8, y: y - 0.8, width: 1.6, height: 1.6))
            em.setFillColor(pair[idx].cg(L.lamps * 0.88))
            em.fillEllipse(in: CGRect(x: ox + x - 1.25, y: y - 1.25, width: 2.5, height: 2.5))
            // Soft vertical truss uplights.
            if Int(x) % 9 == 0 {
                em.setStrokeColor(pair[idx].cg(L.lamps * 0.28))
                em.setLineWidth(0.85)
                em.move(to: CGPoint(x: ox + x, y: y + 1.0))
                em.addLine(to: CGPoint(x: ox + x, y: deck - 1.0))
                em.strokePath()
            }
        }
    }

    // Extract RGBA bytes & apply dual-pass CoreImage optical bloom!
    var cityBuf = readBytes(from: ctx)
    compositeBloom(&cityBuf, em, pw: pw, ph: ph)

    // 7. Optical Brisbane River Reflection (Schlick Fresnel + wave refraction + luminous light streaks).
    let wyP = min(ph - 1, Int((wy * sc).rounded()))
    var compR = [Double](repeating: 0, count: pw * wyP)
    var compG = [Double](repeating: 0, count: pw * wyP)
    var compB = [Double](repeating: 0, count: pw * wyP)
    for i in 0..<(pw * wyP) {
        let o = i * 4
        let ca = Double(cityBuf[o + 3]) / 255.0
        let sr = Double(skyBuf[o]), sg = Double(skyBuf[o + 1]), sb = Double(skyBuf[o + 2])
        if ca >= 0.996 {
            compR[i] = Double(cityBuf[o])
            compG[i] = Double(cityBuf[o + 1])
            compB[i] = Double(cityBuf[o + 2])
        } else if ca > 0.002 {
            let ica = 1.0 - ca
            // cityBuf is premultiplied.
            compR[i] = Double(cityBuf[o]) + sr * ica
            compG[i] = Double(cityBuf[o + 1]) + sg * ica
            compB[i] = Double(cityBuf[o + 2]) + sb * ica
        } else {
            compR[i] = sr
            compG[i] = sg
            compB[i] = sb
        }
    }

    let deepWater = mixOklab(RGB.hex("#1d4952").scaled(L.light), L.stops[0], 0.45)
    let waterH = max(1.0, Double(ph - wyP))
    let chop = 0.72 + clamp(s.wind / 28.0, 0.0, 1.9)
    let sunny = s.alt > -3.0
    let glX = (sunny ? s.sunX : s.moonX) * sc
    let glPower = (1.0 - L.gloom) * (sunny ? clamp(1.08 - s.alt / 55.0, 0.25, 1.0) : (s.moonAlt > 0.0 ? s.moonIllum * 0.85 : 0.0))
    let glCol = sunny ? mixOklab(RGB.hex("#fff9dc"), RGB.hex("#ffba66"), clamp(1.0 - s.alt / 12.0)) : RGB.hex("#dfe8ff")

    for py in wyP..<ph {
        let d = Double(py - wyP)
        let f = d / waterH
        // Schlick Fresnel reflectance: crisp reflection near far shore, deeper teal near foreground.
        let reflStrength = 0.28 + 0.56 * pow(1.0 - f, 1.45)
        let tintAmt = 1.0 - reflStrength
        let bankAO = d < 3.8 * sc ? (0.58 + 0.42 * (d / (3.8 * sc))) : 1.0
        let syBase = max(0, min(wyP - 1, Int((Double(wyP - 1) - d * 1.12).rounded())))
        let amp = (0.7 + f * 4.2) * chop * sc * 0.52

        for px in 0..<pw {
            // Multi-frequency wave refraction (tight near shore, rolling foreground swells).
            let wave1 = sin(d * 0.34 / sc + Double(px) * 0.028 / sc) * 0.45
            let wave2 = (Double(fbm(Float(px) / Float(24.0 * sc), Float(d) / Float(3.4 * sc), 3)) - 0.5) * 1.65
            let sx = max(0, min(pw - 1, Int((Double(px) + (wave1 + wave2) * amp).rounded())))

            // Soft 5-tap vertical kernel simulates gentle water diffusion.
            let s0 = max(0, syBase - Int(2.0 * sc))
            let s1 = max(0, syBase - Int(sc))
            let s3 = min(wyP - 1, syBase + Int(sc))
            let s4 = min(wyP - 1, syBase + Int(2.0 * sc))
            var r = (compR[s0 * pw + sx] * 0.12 + compR[s1 * pw + sx] * 0.22 + compR[syBase * pw + sx] * 0.32 + compR[s3 * pw + sx] * 0.22 + compR[s4 * pw + sx] * 0.12) * bankAO
            var g = (compG[s0 * pw + sx] * 0.12 + compG[s1 * pw + sx] * 0.22 + compG[syBase * pw + sx] * 0.32 + compG[s3 * pw + sx] * 0.22 + compG[s4 * pw + sx] * 0.12) * bankAO
            var b = (compB[s0 * pw + sx] * 0.12 + compB[s1 * pw + sx] * 0.22 + compB[syBase * pw + sx] * 0.32 + compB[s3 * pw + sx] * 0.22 + compB[s4 * pw + sx] * 0.12) * bankAO

            // Luminous highlight boost for reflected lights (Story Bridge LEDs & glowing windows).
            let lum = (r * 0.299 + g * 0.587 + b * 0.114) / 255.0
            let lightBoost = lum > 0.55 ? (lum - 0.55) * 0.48 : 0.0
            let effTint = clamp(tintAmt - lightBoost)
            r += (deepWater.r - r) * effTint
            g += (deepWater.g - g) * effTint
            b += (deepWater.b - b) * effTint

            // Delicate crest sheen & specular sun/moon glitter scattered across wave facets.
            let crest = sin(d * 0.48 / sc + Double(fbm(Float(px) / Float(16.0 * sc), Float(d) / Float(3.0 * sc), 2)) * 5.2)
            r += crest * 5.0
            g += crest * 6.5
            b += crest * 8.0

            if glPower > 0.05 {
                let spread = (10.0 + d * 0.42) * sc
                let dx = abs(Double(px) - glX)
                if dx < spread * 2.2 {
                    let gEnv = exp(-(dx * dx) / (spread * spread * 0.48))
                    let spark = Double(fbm(Float(px) / Float(5.0 * sc), Float(d) / Float(1.6 * sc), 2))
                    if spark > 0.56 {
                        let sA = clamp((spark - 0.56) * 2.6) * gEnv * glPower * (0.45 + 0.35 * (1.0 - f))
                        r += (glCol.r - r) * sA
                        g += (glCol.g - g) * sA
                        b += (glCol.b - b) * sA
                    }
                }
            }

            let o = (py * pw + px) * 4
            cityBuf[o] = clampByte(r)
            cityBuf[o + 1] = clampByte(g)
            cityBuf[o + 2] = clampByte(b)
            cityBuf[o + 3] = 255
        }
    }

    return (cityBuf, windows)
}

// MARK: - Layer 3: Foreground Kangaroo Point Bank & Sweeping Seasonal Tree

func renderBank(_ s: Scene, _ L: Lighting) -> [UInt8] {
    let pw = s.pw
    let ph = s.ph
    let sc = s.scale
    let ctx = makeTopDownContext(pw: pw, ph: ph, scale: sc)
    let w = Double(s.w)
    let h = Double(s.h)

    let gDark = RGB.hex("#153322").scaled(L.light)
    let gMid = RGB.hex("#2a5b32").scaled(L.light)
    let gHi = RGB.hex("#508e43").scaled(L.light)

    // Smooth shaded riverfront slope in bottom-right corner.
    let bankW = 114.0
    let bankStart = w - bankW
    let slope = CGMutablePath()
    slope.move(to: CGPoint(x: bankStart, y: h))
    for px in stride(from: bankStart, through: w, by: 2.0) {
        let u = clamp((px - bankStart) / bankW)
        let topH = 14.0 * pow(u, 0.72) + 2.2 * Double(fbm(Float(px / 14.0), 3.1, 3))
        slope.addLine(to: CGPoint(x: px, y: h - topH))
    }
    slope.addLine(to: CGPoint(x: w, y: h))
    slope.closeSubpath()
    ctx.saveGState()
    ctx.addPath(slope)
    ctx.clip()
    fillLinearGradient(ctx, rect: CGRect(x: bankStart, y: h - 24, width: bankW, height: 24), from: gHi.cg(), to: gDark.cg(), start: CGPoint(x: w - 18, y: h - 18), end: CGPoint(x: w - 18, y: h))
    // Organic botanical turf tufts.
    for i in 0..<85 {
        let u = hash2(i, 301)
        let gx = bankStart + u * bankW
        let maxH = 13.5 * pow(u, 0.72)
        let gy = h - hash2(i, 302) * maxH
        let gr = 1.6 + hash2(i, 303) * 3.0
        ctx.setFillColor((hash2(i, 304) > 0.45 ? gMid : gDark).cg(0.55))
        ctx.fillEllipse(in: CGRect(x: gx - gr, y: gy - gr * 0.65, width: gr * 2, height: gr * 1.3))
    }
    ctx.restoreGState()

    // Graceful curved umbrella trunk & limbs.
    let tx = w - 22.0, ty = h - 9.0
    let bark = RGB.hex("#553e2e").scaled(L.light).cg()
    let barkD = RGB.hex("#2f2017").scaled(L.light).cg()
    strokeLine(ctx, tx + 1.0, ty + 3.0, tx + 3.2, ty - 16.0, 3.6, barkD)
    strokeLine(ctx, tx + 0.1, ty + 3.0, tx + 2.4, ty - 16.0, 1.6, bark)
    let branches: [(Double, Double, Double, Double, Double)] = [
        (tx + 2.0, ty - 10.0, tx - 18.0, ty - 20.5, 2.0),
        (tx + 2.5, ty - 12.0, tx + 19.0, ty - 21.5, 1.8),
        (tx + 2.0, ty - 13.0, tx - 7.0, ty - 24.5, 1.35),
        (tx + 3.0, ty - 14.0, tx + 7.5, ty - 24.5, 1.25),
        (tx - 6.0, ty - 15.0, tx - 22.0, ty - 23.0, 1.0),
    ]
    for (x0, y0, x1, y1, bw) in branches {
        strokeLine(ctx, x0, y0, x1, y1, bw, barkD)
    }

    var buf = readBytes(from: ctx)

    // Painterly fBM-dappled umbrella canopy with sunlit upper blossoms & shaded undersides.
    let (fDarkRaw, fMidRaw, fHiRaw) = blossomPalette(s.month)
    let fDark = fDarkRaw.scaled(L.light)
    let fMid = fMidRaw.scaled(L.light)
    let fHi = fHiRaw.scaled(L.light)
    let crown: [(Double, Double, Double, Double)] = [
        (-21, -23, 14.5, 5.8),
        (-4, -27.5, 20.5, 7.8),
        (17, -23, 16.5, 6.8),
        (-10, -21, 13.0, 4.9),
        (9, -20, 12.0, 4.6),
    ]
    for (i, (cx, cy, rx, ry)) in crown.enumerated() {
        let pcx = (tx + cx) * sc
        let pcy = (ty + cy) * sc
        let rxs = rx * sc, rys = ry * sc
        let x0 = max(0, Int(floor(pcx - rxs - 2)))
        let y0 = max(0, Int(floor(pcy - rys - 2)))
        let x1 = min(pw - 1, Int(ceil(pcx + rxs + 2)))
        let y1 = min(ph - 1, Int(ceil(pcy + rys + 2)))
        for yy in y0...y1 {
            let ny = (Double(yy) - pcy) / rys
            for xx in x0...x1 {
                let nx = (Double(xx) - pcx) / rxs
                let r2 = nx * nx + ny * ny
                if r2 > 1.38 { continue }
                let n = Double(fbm(Float(xx) / Float(3.8 * sc) + Float(i) * 3.1, Float(yy) / Float(3.1 * sc) + 5.7, 4))
                let edge = clamp((0.92 + (n - 0.5) * 0.72 - r2) * 5.0)
                if edge <= 0.015 { continue }
                let shade = clamp(-ny * 0.58 + (n - 0.44) * 1.25)
                var col = mixRGB(fDark, fMid, clamp(shade * 1.45))
                col = mixRGB(col, fHi, clamp((shade - 0.42) * 1.75))
                if n < 0.27 { col = mixRGB(col, gMid, 0.55) }
                blendOver(&buf, yy * pw + xx, col.r, col.g, col.b, edge * 0.96)
            }
        }
    }

    return buf
}

// MARK: - PNG Writer (ImageIO)

func writePNG(_ buf: [UInt8], pw: Int, ph: Int, path: String) -> Bool {
    let cs = CGColorSpace(name: CGColorSpace.sRGB)!
    let data = Data(buf)
    guard let provider = CGDataProvider(data: data as CFData),
          let img = CGImage(
            width: pw, height: ph, bitsPerComponent: 8, bitsPerPixel: 32,
            bytesPerRow: pw * 4, space: cs,
            bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
            provider: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent
          ),
          let dest = CGImageDestinationCreateWithURL(URL(fileURLWithPath: path) as CFURL, UTType.png.identifier as CFString, 1, nil)
    else { return false }
    CGImageDestinationAddImage(dest, img, nil)
    return CGImageDestinationFinalize(dest)
}

// MARK: - Main

let s = parseArgs()
let L = computeLighting(s)
let sky = renderSky(s, L)
let (city, windows) = renderCity(s, L, sky)
let bank = renderBank(s, L)

let okSky = writePNG(sky, pw: s.pw, ph: s.ph, path: "\(s.outPrefix)-sky.png")
let okCity = writePNG(city, pw: s.pw, ph: s.ph, path: "\(s.outPrefix)-city.png")
let okBank = writePNG(bank, pw: s.pw, ph: s.ph, path: "\(s.outPrefix)-bank.png")

guard okSky && okCity && okBank else {
    fputs("herdr-brisbane-render: failed to write PNGs\n", stderr)
    exit(1)
}

let winJSON = windows.map { String(format: "[%.1f,%.1f,\"%@\"]", $0.x, $0.y, $0.color) }.joined(separator: ",")
print("{\"windows\":[\(winJSON)]}")
