//! The part's name, raised on the top of the skate's rim, so a print can be told from the others
//! once it's off the plate.
//!
//! The text runs along the middle of the rim's top (the line `rim width / 2` in from the lip),
//! following the outline round its bends, upright when read from outside the skate, centred on
//! the skate's front (its lowest y). The letters are a simple stroke font: lines `stroke` thick,
//! `height` tall (most of the rim's width), raised `depth` above the rim.

/// A letter's strokes on a 4 x 6 grid (x across, y up), cap height 6.
fn glyph(c: char) -> &'static [&'static [(f32, f32)]] {
    const O: &[(f32, f32)] = &[(1.0, 0.0), (0.0, 1.0), (0.0, 5.0), (1.0, 6.0), (3.0, 6.0), (4.0, 5.0), (4.0, 1.0), (3.0, 0.0), (1.0, 0.0)];
    const P: &[(f32, f32)] = &[(0.0, 0.0), (0.0, 6.0), (3.0, 6.0), (4.0, 5.0), (4.0, 4.0), (3.0, 3.0), (0.0, 3.0)];
    match c.to_ascii_uppercase() {
        'A' => &[&[(0.0, 0.0), (0.0, 4.0), (2.0, 6.0), (4.0, 4.0), (4.0, 0.0)], &[(0.0, 3.0), (4.0, 3.0)]],
        'B' => &[&[(0.0, 0.0), (0.0, 6.0), (3.0, 6.0), (4.0, 5.0), (4.0, 4.0), (3.0, 3.0), (0.0, 3.0)], &[(3.0, 3.0), (4.0, 2.0), (4.0, 1.0), (3.0, 0.0), (0.0, 0.0)]],
        'C' => &[&[(4.0, 5.0), (3.0, 6.0), (1.0, 6.0), (0.0, 5.0), (0.0, 1.0), (1.0, 0.0), (3.0, 0.0), (4.0, 1.0)]],
        'D' => &[&[(0.0, 0.0), (0.0, 6.0), (2.0, 6.0), (4.0, 4.0), (4.0, 2.0), (2.0, 0.0), (0.0, 0.0)]],
        'E' => &[&[(4.0, 6.0), (0.0, 6.0), (0.0, 0.0), (4.0, 0.0)], &[(0.0, 3.0), (3.0, 3.0)]],
        'F' => &[&[(4.0, 6.0), (0.0, 6.0), (0.0, 0.0)], &[(0.0, 3.0), (3.0, 3.0)]],
        'G' => &[&[(4.0, 5.0), (3.0, 6.0), (1.0, 6.0), (0.0, 5.0), (0.0, 1.0), (1.0, 0.0), (3.0, 0.0), (4.0, 1.0), (4.0, 3.0), (2.0, 3.0)]],
        'H' => &[&[(0.0, 0.0), (0.0, 6.0)], &[(4.0, 0.0), (4.0, 6.0)], &[(0.0, 3.0), (4.0, 3.0)]],
        'I' => &[&[(1.0, 6.0), (3.0, 6.0)], &[(2.0, 6.0), (2.0, 0.0)], &[(1.0, 0.0), (3.0, 0.0)]],
        'J' => &[&[(4.0, 6.0), (4.0, 1.0), (3.0, 0.0), (1.0, 0.0), (0.0, 1.0)]],
        'K' => &[&[(0.0, 0.0), (0.0, 6.0)], &[(4.0, 6.0), (0.0, 2.0)], &[(1.0, 3.0), (4.0, 0.0)]],
        'L' => &[&[(0.0, 6.0), (0.0, 0.0), (4.0, 0.0)]],
        'M' => &[&[(0.0, 0.0), (0.0, 6.0), (2.0, 3.0), (4.0, 6.0), (4.0, 0.0)]],
        'N' => &[&[(0.0, 0.0), (0.0, 6.0), (4.0, 0.0), (4.0, 6.0)]],
        'O' => &[O],
        'P' => &[P],
        'Q' => &[O, &[(2.0, 2.0), (4.0, 0.0)]],
        'R' => &[P, &[(2.0, 3.0), (4.0, 0.0)]],
        'S' => &[&[(4.0, 5.0), (3.0, 6.0), (1.0, 6.0), (0.0, 5.0), (0.0, 4.0), (1.0, 3.0), (3.0, 3.0), (4.0, 2.0), (4.0, 1.0), (3.0, 0.0), (1.0, 0.0), (0.0, 1.0)]],
        'T' => &[&[(0.0, 6.0), (4.0, 6.0)], &[(2.0, 6.0), (2.0, 0.0)]],
        'U' => &[&[(0.0, 6.0), (0.0, 1.0), (1.0, 0.0), (3.0, 0.0), (4.0, 1.0), (4.0, 6.0)]],
        'V' => &[&[(0.0, 6.0), (2.0, 0.0), (4.0, 6.0)]],
        'W' => &[&[(0.0, 6.0), (1.0, 0.0), (2.0, 3.0), (3.0, 0.0), (4.0, 6.0)]],
        'X' => &[&[(0.0, 6.0), (4.0, 0.0)], &[(0.0, 0.0), (4.0, 6.0)]],
        'Y' => &[&[(0.0, 6.0), (2.0, 3.0), (4.0, 6.0)], &[(2.0, 3.0), (2.0, 0.0)]],
        'Z' => &[&[(0.0, 6.0), (4.0, 6.0), (0.0, 0.0), (4.0, 0.0)]],
        '0' => &[O, &[(0.0, 1.0), (4.0, 5.0)]],
        '1' => &[&[(1.0, 5.0), (2.0, 6.0), (2.0, 0.0)], &[(1.0, 0.0), (3.0, 0.0)]],
        '2' => &[&[(0.0, 5.0), (1.0, 6.0), (3.0, 6.0), (4.0, 5.0), (4.0, 4.0), (0.0, 0.0), (4.0, 0.0)]],
        '3' => &[&[(0.0, 5.0), (1.0, 6.0), (3.0, 6.0), (4.0, 5.0), (4.0, 4.0), (3.0, 3.0), (1.0, 3.0)], &[(3.0, 3.0), (4.0, 2.0), (4.0, 1.0), (3.0, 0.0), (1.0, 0.0), (0.0, 1.0)]],
        '4' => &[&[(3.0, 0.0), (3.0, 6.0), (0.0, 2.0), (4.0, 2.0)]],
        '5' => &[&[(4.0, 6.0), (0.0, 6.0), (0.0, 3.0), (3.0, 3.0), (4.0, 2.0), (4.0, 1.0), (3.0, 0.0), (0.0, 0.0)]],
        '6' => &[&[(4.0, 5.0), (3.0, 6.0), (1.0, 6.0), (0.0, 5.0), (0.0, 1.0), (1.0, 0.0), (3.0, 0.0), (4.0, 1.0), (4.0, 2.0), (3.0, 3.0), (0.0, 3.0)]],
        '7' => &[&[(0.0, 6.0), (4.0, 6.0), (1.0, 0.0)]],
        '8' => &[&[(1.0, 3.0), (0.0, 4.0), (0.0, 5.0), (1.0, 6.0), (3.0, 6.0), (4.0, 5.0), (4.0, 4.0), (3.0, 3.0), (1.0, 3.0), (0.0, 2.0), (0.0, 1.0), (1.0, 0.0), (3.0, 0.0), (4.0, 1.0), (4.0, 2.0), (3.0, 3.0)]],
        '9' => &[&[(4.0, 3.0), (1.0, 3.0), (0.0, 4.0), (0.0, 5.0), (1.0, 6.0), (3.0, 6.0), (4.0, 5.0), (4.0, 1.0), (3.0, 0.0), (1.0, 0.0), (0.0, 1.0)]],
        '-' => &[&[(1.0, 3.0), (3.0, 3.0)]],
        '_' => &[&[(0.0, 0.0), (4.0, 0.0)]],
        '.' => &[&[(1.7, 0.0), (2.3, 0.0)]],
        '/' => &[&[(0.0, 0.0), (4.0, 6.0)]],
        '+' => &[&[(2.0, 1.0), (2.0, 5.0)], &[(0.0, 3.0), (4.0, 3.0)]],
        '(' => &[&[(3.0, 6.0), (2.0, 5.0), (2.0, 1.0), (3.0, 0.0)]],
        ')' => &[&[(1.0, 6.0), (2.0, 5.0), (2.0, 1.0), (1.0, 0.0)]],
        '#' => &[&[(1.0, 0.0), (1.0, 6.0)], &[(3.0, 0.0), (3.0, 6.0)], &[(0.0, 2.0), (4.0, 2.0)], &[(0.0, 4.0), (4.0, 4.0)]],
        _ => &[],
    }
}

/// grid units per letter (4 wide and 1 apart)
const ADVANCE: f64 = 5.0;
/// stroke width in grid units (of the cap height's 6)
const STROKE_UNITS: f64 = 0.9;

/// What's left to print of a name: the letters the font has, upper case, spaces kept (and
/// a file's extension dropped).
pub fn clean(name: &str) -> String {
    let lower = name.to_ascii_lowercase();
    let base = [".stl", ".step", ".stp", ".3mf", ".obj"].iter().find(|e| lower.ends_with(*e)).map(|e| &name[..name.len() - e.len()]).unwrap_or(name);
    base.chars().map(|c| if c == ' ' || !glyph(c).is_empty() { c.to_ascii_uppercase() } else { '-' }).collect::<String>().trim().to_string()
}

/// A closed path (the rim's middle line), resampled evenly, with which way is in at each point.
pub struct Path {
    pts: Vec<[f64; 2]>,
    step: f64,
}

impl Path {
    /// `loop_pts`: a closed polyline (inside on its left: counter-clockwise round a pad).
    pub fn new(loop_pts: &[[f64; 2]], step: f64) -> Option<Path> {
        if loop_pts.len() < 3 {
            return None;
        }
        let n = loop_pts.len();
        let seg = |i: usize| {
            let (a, b) = (loop_pts[i], loop_pts[(i + 1) % n]);
            ((b[0] - a[0]).hypot(b[1] - a[1]), a, b)
        };
        let total: f64 = (0..n).map(|i| seg(i).0).sum();
        if total < step * 4.0 {
            return None;
        }
        let count = (total / step).floor() as usize;
        let step = total / count as f64;
        let mut pts = Vec::with_capacity(count);
        let (mut i, mut into) = (0usize, 0.0f64);
        for k in 0..count {
            let s = k as f64 * step;
            let mut acc = into;
            while i < n && acc + seg(i).0 < s {
                acc += seg(i).0;
                i += 1;
            }
            into = acc;
            let (len, a, b) = seg(i.min(n - 1));
            let t = if len > 0.0 { ((s - acc) / len).clamp(0.0, 1.0) } else { 0.0 };
            pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        }
        Some(Path { pts, step })
    }

    pub fn length(&self) -> f64 {
        self.pts.len() as f64 * self.step
    }

    fn index(&self, s: f64) -> (usize, f64) {
        let n = self.pts.len();
        let u = (s / self.step).rem_euclid(n as f64);
        (u.floor() as usize % n, u - u.floor())
    }

    /// Where the path is `s` mm along (wrapping round).
    pub fn at(&self, s: f64) -> [f64; 2] {
        let n = self.pts.len();
        let (i, t) = self.index(s);
        let (a, b) = (self.pts[i], self.pts[(i + 1) % n]);
        [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
    }

    /// The way in (the left of the direction of travel) at `s`, smoothed over `span` mm.
    pub fn inward(&self, s: f64, span: f64) -> [f64; 2] {
        let (a, b) = (self.at(s - span), self.at(s + span));
        let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
        let l = dx.hypot(dy).max(1e-9);
        [-dy / l, dx / l]
    }

    /// Where to centre `len` mm of text: on the straightest stretch (least turning, so the letters
    /// don't crowd on a bend), toward the front (low y) when stretches are about as straight.
    pub fn centre_for(&self, len: f64) -> f64 {
        let n = self.pts.len();
        let turn = self.turns();
        let half = ((len * 0.5 / self.step).ceil() as usize).min(n / 2);
        let (ylo, yhi) = self.pts.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), p| (lo.min(p[1]), hi.max(p[1])));
        let mut best = (f64::INFINITY, 0usize);
        for c in (0..n).step_by(((0.25 / self.step) as usize).max(1)) {
            let bend: f64 = (0..=2 * half).map(|j| turn[(c + n - half + j) % n]).sum();
            let back = (self.pts[c][1] - ylo) / (yhi - ylo).max(1e-6);
            // the front unless the back is straighter by more than about a radian of bend
            let score = bend + 1.0 * back;
            if score < best.0 {
                best = (score, c);
            }
        }
        best.1 as f64 * self.step
    }

    /// How much the path turns at each point (radians per point), smoothed over about 0.3 mm (the
    /// contour has small grid wiggles).
    fn turns(&self) -> Vec<f64> {
        let n = self.pts.len();
        let dir = |i: usize| {
            let (a, b) = (self.pts[i % n], self.pts[(i + 1) % n]);
            (b[1] - a[1]).atan2(b[0] - a[0])
        };
        let k = ((0.3 / self.step).round() as usize).max(1);
        (0..n).map(|i| {
            let mut d = dir(i + k) - dir(i + n - k);
            while d > std::f64::consts::PI { d -= std::f64::consts::TAU; }
            while d < -std::f64::consts::PI { d += std::f64::consts::TAU; }
            d.abs() / (2 * k) as f64
        }).collect()
    }

    /// The straightest place to centre `len` mm of text with its centre between `from` and `to` (mm along).
    fn straightest_between(&self, len: f64, from: f64, to: f64, turn: &[f64]) -> f64 {
        let n = self.pts.len();
        let half = ((len * 0.5 / self.step).ceil() as usize).min(n / 2);
        let bend = |c: usize| (0..=2 * half).map(|j| turn[(c + n - half + j) % n]).sum::<f64>();
        let (a, b) = ((from / self.step).round() as i64, (to / self.step).round() as i64);
        let step = ((0.25 / self.step) as i64).max(1);
        let mut best = (f64::INFINITY, a);
        let mut c = a;
        while c <= b {
            let i = c.rem_euclid(n as i64) as usize;
            let v = bend(i);
            if v < best.0 {
                best = (v, c);
            }
            c += step;
        }
        best.1 as f64 * self.step
    }
}

/// The text's strokes along the path: polylines in mm, and the stroke's radius. The text is
/// `height` tall (shrunk to fit the path, down to `min_height`; then cut short).
///
/// It goes round more than once, so it can be read from all round the part: as many copies as leave
/// a gap about as long as the name between each (perimeter / (2 x the name's length), at least one).
/// The rim is shared out equally between them, starting from the first copy's place (its straightest
/// stretch, toward the front); each copy moves within its share to the straightest spot. Any side
/// that's long enough to hold the name gets one.
pub fn lay_out(text: &str, path: &Path, height: f64, min_height: f64) -> (Vec<Vec<[f64; 2]>>, f64) {
    let chars: Vec<char> = text.chars().collect();
    if chars.is_empty() {
        return (Vec::new(), 0.0);
    }
    let room = path.length() * 0.9;
    let len_at = |h: f64, n: usize| (n as f64 * ADVANCE - 1.0) * h / 6.0;
    let mut h = height;
    let mut n = chars.len();
    if len_at(h, n) > room {
        h = (room / len_at(1.0, n)).max(min_height).min(height);
        while n > 1 && len_at(h, n) > room {
            n -= 1;
        }
    }
    let u = h / 6.0;
    let len = len_at(h, n);
    let span = (h * 0.6).max(path.step * 2.0);
    let perimeter = path.length();
    let copies = ((perimeter / (2.0 * len)).floor() as usize).max(1);
    let share = perimeter / copies as f64;
    let first = path.centre_for(len);
    let turn = path.turns();
    let mut strokes = Vec::new();
    for copy in 0..copies {
        let centre = if copy == 0 {
            first
        } else {
            // within its share, keeping clear of the next and last copies
            let mid = first + copy as f64 * share;
            let slack = ((share - len) * 0.5).max(0.0);
            path.straightest_between(len, mid - slack * 0.8, mid + slack * 0.8, &turn)
        };
        strokes.extend(letters(&chars[..n], path, centre - len / 2.0, u, span));
    }
    (strokes, STROKE_UNITS * u * 0.5)
}

/// One copy's strokes, starting `start` mm along the path.
fn letters(chars: &[char], path: &Path, start: f64, u: f64, span: f64) -> Vec<Vec<[f64; 2]>> {
    let mut strokes = Vec::new();
    for (k, &c) in chars.iter().enumerate() {
        for stroke in glyph(c) {
            let mut line = Vec::new();
            for w in stroke.windows(2).flat_map(|w| {
                // split long lines so the letter bends with the path
                let (a, b) = (w[0], w[1]);
                let parts = (((b.0 - a.0).hypot(b.1 - a.1)) / 0.5).ceil().max(1.0) as usize;
                (0..parts).map(move |i| (a.0 + (b.0 - a.0) * i as f32 / parts as f32, a.1 + (b.1 - a.1) * i as f32 / parts as f32))
            }) {
                line.push(place(path, start, k, u, span, w));
            }
            if let Some(&last) = stroke.last() {
                line.push(place(path, start, k, u, span, last));
            }
            strokes.push(line);
        }
    }
    strokes
}

fn place(path: &Path, start: f64, k: usize, u: f64, span: f64, (gx, gy): (f32, f32)) -> [f64; 2] {
    let s = start + (k as f64 * ADVANCE + gx as f64) * u;
    let p = path.at(s);
    let n = path.inward(s, span);
    // the letters stand on the path's middle: up is in, toward the skate's middle
    let v = (gy as f64 - 3.0) * u;
    [p[0] + n[0] * v, p[1] + n[1] * v]
}

/// Closed contours of `field` (w x h, cell centres at `origin` + (i + 0.5) * cell) at `level`, each
/// counter-clockwise round the side above the level. Marching squares.
pub fn contours(field: &[f32], w: usize, h: usize, origin: (f64, f64), cell: f64, level: f32) -> Vec<Vec<[f64; 2]>> {
    use std::collections::HashMap;
    let v = |i: usize, j: usize| field[j * w + i] - level;
    let pos = |i: usize, j: usize| [origin.0 + (i as f64 + 0.5) * cell, origin.1 + (j as f64 + 0.5) * cell];
    // edge ids: horizontal edge from (i, j) to (i + 1, j) = 2k, vertical from (i, j) to (i, j + 1) = 2k + 1
    let hk = |i: usize, j: usize| 2 * (j * w + i);
    let vk = |i: usize, j: usize| 2 * (j * w + i) + 1;
    let cross = |key: usize| -> [f64; 2] {
        let k = key / 2;
        let (i, j) = (k % w, k / w);
        let (a, b) = if key % 2 == 0 { ((i, j), (i + 1, j)) } else { ((i, j), (i, j + 1)) };
        let (va, vb) = (v(a.0, a.1), v(b.0, b.1));
        let t = (va / (va - vb)).clamp(0.0, 1.0) as f64;
        let (pa, pb) = (pos(a.0, a.1), pos(b.0, b.1));
        [pa[0] + (pb[0] - pa[0]) * t, pa[1] + (pb[1] - pa[1]) * t]
    };
    // directed segments, with the inside (above the level) on their left
    let mut next: HashMap<usize, usize> = HashMap::new();
    for j in 0..h.saturating_sub(1) {
        for i in 0..w.saturating_sub(1) {
            let (a, b, c, d) = (v(i, j), v(i + 1, j), v(i + 1, j + 1), v(i, j + 1));
            let idx = (a > 0.0) as u8 | ((b > 0.0) as u8) << 1 | ((c > 0.0) as u8) << 2 | ((d > 0.0) as u8) << 3;
            let (bottom, right, top, left) = (hk(i, j), vk(i + 1, j), hk(i, j + 1), vk(i, j));
            let centre = (a + b + c + d) * 0.25 > 0.0;
            // corners counter-clockwise: a (bottom-left), b, c, d
            let segs: &[(usize, usize)] = match idx {
                0 | 15 => &[],
                1 => &[(left, bottom)],
                2 => &[(bottom, right)],
                3 => &[(left, right)],
                4 => &[(right, top)],
                5 => if centre { &[(left, top), (right, bottom)] } else { &[(left, bottom), (right, top)] },
                6 => &[(bottom, top)],
                7 => &[(left, top)],
                8 => &[(top, left)],
                9 => &[(top, bottom)],
                10 => if centre { &[(bottom, left), (top, right)] } else { &[(bottom, right), (top, left)] },
                11 => &[(top, right)],
                12 => &[(right, left)],
                13 => &[(right, bottom)],
                14 => &[(bottom, left)],
                _ => &[],
            };
            // the pairs above run with the inside on their right: walk them backwards
            for &(from, to) in segs {
                next.insert(to, from);
            }
        }
    }
    let mut loops = Vec::new();
    let keys: Vec<usize> = next.keys().copied().collect();
    let mut used = std::collections::HashSet::new();
    for start in keys {
        if used.contains(&start) {
            continue;
        }
        let mut line = Vec::new();
        let mut k = start;
        let mut closed = false;
        while used.insert(k) {
            line.push(cross(k));
            match next.get(&k) {
                Some(&n) => {
                    if n == start {
                        closed = true;
                        break;
                    }
                    k = n;
                }
                None => break,
            }
        }
        if closed && line.len() >= 3 {
            loops.push(line);
        }
    }
    loops
}

/// Signed area (positive: counter-clockwise).
pub fn area(pts: &[[f64; 2]]) -> f64 {
    let n = pts.len();
    (0..n).map(|i| {
        let (a, b) = (pts[i], pts[(i + 1) % n]);
        a[0] * b[1] - b[0] * a[1]
    }).sum::<f64>() * 0.5
}

pub fn contains(pts: &[[f64; 2]], p: [f64; 2]) -> bool {
    let n = pts.len();
    let mut inside = false;
    for i in 0..n {
        let (a, b) = (pts[i], pts[(i + n - 1) % n]);
        if (a[1] > p[1]) != (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0] {
            inside = !inside;
        }
    }
    inside
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_keep_what_the_font_can_draw() {
        assert_eq!(clean("bracket v2.stl"), "BRACKET V2");
        assert_eq!(clean("Motor_Mount (left).STEP"), "MOTOR_MOUNT (LEFT)");
        assert_eq!(clean("héllo"), "H-LLO");
    }

    #[test]
    fn a_circle_field_gives_one_counter_clockwise_loop() {
        let (w, h, cell) = (100, 100, 0.1);
        let field: Vec<f32> = (0..w * h).map(|k| {
            let (i, j) = ((k % w) as f64, (k / w) as f64);
            (3.0 - ((i + 0.5) * cell - 5.0).hypot((j + 0.5) * cell - 5.0)) as f32
        }).collect();
        let loops = contours(&field, w, h, (0.0, 0.0), cell, 1.0);
        assert_eq!(loops.len(), 1);
        let l = &loops[0];
        assert!(area(l) > 0.0, "counter-clockwise");
        for p in l {
            assert!(((p[0] - 5.0).hypot(p[1] - 5.0) - 2.0).abs() < 0.02);
        }
        let path = Path::new(l, 0.05).unwrap();
        assert!((path.length() - 2.0 * std::f64::consts::PI * 2.0).abs() < 0.1);
        // on a circle every stretch bends alike: the text goes on the front (the bottom), and in points up there
        let f = path.centre_for(1.0);
        let p = path.at(f);
        assert!((p[1] - 3.0).abs() < 0.1, "{p:?}");
        let n = path.inward(f, 0.2);
        assert!(n[1] > 0.95, "in is up at the front: {n:?}");
        let (strokes, r) = lay_out("AB", &path, 0.8, 0.5);
        assert!(!strokes.is_empty() && r > 0.0);
        // every stroke point is within the band the text takes round the line
        for s in &strokes {
            for p in s {
                let d = (p[0] - 5.0).hypot(p[1] - 5.0);
                assert!((d - 2.0).abs() <= 0.45, "{d}");
            }
        }
    }
    #[test]
    fn the_name_goes_round_as_often_as_fits_with_a_name_s_gap_between() {
        // a circle of radius 10: perimeter 62.8 mm; "AB" 0.8 mm tall is 1.2 mm long -> 26 copies
        let (w, h, cell) = (300, 300, 0.1);
        let field: Vec<f32> = (0..w * h).map(|k| {
            let (i, j) = ((k % w) as f64, (k / w) as f64);
            (11.0 - ((i + 0.5) * cell - 15.0).hypot((j + 0.5) * cell - 15.0)) as f32
        }).collect();
        let l = &contours(&field, w, h, (0.0, 0.0), cell, 1.0)[0];
        let path = Path::new(l, 0.05).unwrap();
        let one = letters(&['A', 'B'], &path, 0.0, 0.8 / 6.0, 0.5).len();
        let (strokes, _) = lay_out("AB", &path, 0.8, 0.5);
        let copies = strokes.len() / one;
        let expect = (path.length() / (2.0 * 1.2)).floor() as usize;
        assert_eq!(copies, expect, "{copies} copies round a {:.1} mm rim", path.length());
        // a long name (13.9 mm) on the same rim: twice; on a rim too short for two: once
        let long: Vec<char> = "A VERY LONG PART NAME".chars().collect();
        let each = letters(&long, &path, 0.0, 0.8 / 6.0, 0.5).len();
        assert_eq!(lay_out("A VERY LONG PART NAME", &path, 0.8, 0.5).0.len(), 2 * each);
        let small = &contours(&field, w, h, (0.0, 0.0), cell, 7.0)[0]; // radius 4: 25 mm round
        let small = Path::new(small, 0.05).unwrap();
        assert_eq!(lay_out("A VERY LONG PART NAME", &small, 0.8, 0.5).0.len(), letters(&long, &small, 0.0, 0.8 / 6.0, 0.5).len());
        // copies don't overlap: every copy's first stroke starts at its own place round the circle
        let (strokes, _) = lay_out("AB", &path, 0.8, 0.5);
        let starts: Vec<f64> = strokes.chunks(one).map(|c| (c[0][0][1] - 15.0).atan2(c[0][0][0] - 15.0)).collect();
        let mut sorted = starts.clone();
        sorted.sort_by(f64::total_cmp);
        for w in sorted.windows(2) {
            assert!((w[1] - w[0]) * 10.0 > 1.2, "copies at least a name apart");
        }
    }

}
