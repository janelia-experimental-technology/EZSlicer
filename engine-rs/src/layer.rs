//! One layer's image, kept as filled spans per row instead of a full bitmap.
//!
//! A 9K screen is 36.8 million pixels; a layer of a part is a few thousand spans. Everything
//! downstream (the printer file's run-length coding, the preview PNG, resin volume, supports)
//! works on spans, so a layer never needs a bitmap. Pixels are either off (0) or on (255).

/// A filled run of pixels in one row: x0 inclusive, x1 exclusive.
pub type Span = (u32, u32);

#[derive(Clone, Debug)]
pub struct Layer {
    pub width: u32,
    pub height: u32,
    rows: Vec<Vec<Span>>,
    /// rows with spans added since they were last merged
    dirty: Vec<bool>,
}

/// A run of equal pixels in reading order (rows one after another), as the file formats code them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Run {
    pub length: u64,
    pub value: u8,
}

impl Layer {
    pub fn new(width: u32, height: u32) -> Self {
        Self { width, height, rows: vec![Vec::new(); height as usize], dirty: vec![false; height as usize] }
    }

    /// Fill x0..=x1 (inclusive, as Python's set_span), clipped to the layer.
    pub fn set_span(&mut self, y: i64, x0: i64, x1: i64) {
        if y < 0 || y >= self.height as i64 {
            return;
        }
        let x0 = x0.max(0);
        let x1 = x1.min(self.width as i64 - 1);
        if x0 > x1 {
            return;
        }
        let y = y as usize;
        self.rows[y].push((x0 as u32, (x1 + 1) as u32));
        self.dirty[y] = true;
    }

    /// A filled disk (Python: LayerRaster.add_disk, same pixels).
    pub fn add_disk(&mut self, cx: i64, cy: i64, radius: i64) {
        let r = radius.max(0);
        let r2 = r * r;
        let y0 = (cy - r).max(0);
        let y1 = (cy + r + 1).min(self.height as i64);
        for y in y0..y1 {
            let dy2 = (y - cy) * (y - cy);
            let dx = (((r2 - dy2).max(0)) as f64).sqrt().floor() as i64;
            self.set_span(y, cx - dx, cx + dx);
        }
    }

    /// A filled ellipse with half-widths rx, ry pixels (slanted posts cut by a layer).
    pub fn add_ellipse(&mut self, cx: f64, cy: f64, rx: f64, ry: f64) {
        if rx <= 0.0 || ry <= 0.0 {
            return;
        }
        let y0 = (cy - ry).floor().max(0.0) as i64;
        let y1 = ((cy + ry).ceil() as i64).min(self.height as i64 - 1);
        for y in y0..=y1 {
            let dy = (y as f64 + 0.5 - cy) / ry;
            if dy.abs() > 1.0 {
                continue;
            }
            let dx = rx * (1.0 - dy * dy).sqrt();
            let a = (cx - dx - 0.5).ceil() as i64;
            let b = (cx + dx - 0.5).floor() as i64;
            self.set_span(y, a, b);
        }
    }

    /// Merge overlapping spans in every changed row.
    pub fn normalize(&mut self) {
        for (y, d) in self.dirty.iter_mut().enumerate() {
            if !*d {
                continue;
            }
            *d = false;
            let row = &mut self.rows[y];
            row.sort_unstable();
            let mut out: Vec<Span> = Vec::with_capacity(row.len());
            for &(a, b) in row.iter() {
                if let Some(last) = out.last_mut() {
                    if a <= last.1 {
                        last.1 = last.1.max(b);
                        continue;
                    }
                }
                out.push((a, b));
            }
            *row = out;
        }
    }

    /// The merged spans of row y (call normalize first).
    pub fn row(&self, y: usize) -> &[Span] {
        debug_assert!(!self.dirty[y], "normalize before reading");
        &self.rows[y]
    }

    pub fn is_empty(&self) -> bool {
        self.rows.iter().all(|r| r.is_empty())
    }

    pub fn count_on(&self) -> u64 {
        self.rows.iter().flatten().map(|&(a, b)| (b - a) as u64).sum()
    }

    /// Add every span of other.
    /// Take `other`'s pixels out of this layer (both normalized).
    pub fn subtract(&mut self, other: &Layer) {
        for (y, cut) in other.rows.iter().enumerate() {
            if cut.is_empty() || y >= self.rows.len() || self.rows[y].is_empty() {
                continue;
            }
            debug_assert!(!self.dirty[y] && !other.dirty[y], "normalize before subtracting");
            let mut out: Vec<Span> = Vec::with_capacity(self.rows[y].len() + cut.len());
            let mut k = 0;
            for &(mut a, b) in &self.rows[y] {
                while k < cut.len() && cut[k].1 <= a {
                    k += 1;
                }
                let mut j = k;
                while a < b {
                    if j >= cut.len() || cut[j].0 >= b {
                        out.push((a, b));
                        break;
                    }
                    let (c0, c1) = cut[j];
                    if c0 > a {
                        out.push((a, c0.min(b)));
                    }
                    a = a.max(c1);
                    j += 1;
                }
            }
            self.rows[y] = out;
        }
    }

    pub fn or_with(&mut self, other: &Layer) {
        for (y, row) in other.rows.iter().enumerate() {
            if !row.is_empty() {
                self.rows[y].extend_from_slice(row);
                self.dirty[y] = true;
            }
        }
    }

    /// Runs in reading order, as Python's LayerRaster.runs: every filled span of every row, and
    /// the gaps between them (a gap may carry over to the next row; filled spans never do).
    pub fn runs(&self) -> Vec<Run> {
        let total = self.width as u64 * self.height as u64;
        let mut out = Vec::new();
        let mut cursor = 0u64;
        for (y, row) in self.rows.iter().enumerate() {
            let base = y as u64 * self.width as u64;
            for &(a, b) in row {
                let start = base + a as u64;
                if start > cursor {
                    out.push(Run { length: start - cursor, value: 0 });
                }
                out.push(Run { length: (b - a) as u64, value: 255 });
                cursor = base + b as u64;
            }
        }
        if cursor < total {
            out.push(Run { length: total - cursor, value: 0 });
        }
        out
    }

    /// The layer as a PNG, `scale` times smaller (a pixel is on if any it covers is on), as
    /// Python's to_png_bytes. Grey, 8 bit.
    pub fn to_png(&self, scale: u32) -> Vec<u8> {
        let scale = scale.max(1);
        let out_w = self.width.div_ceil(scale).max(1);
        let out_h = self.height.div_ceil(scale).max(1);
        let stride = out_w as usize + 1;
        let mut raw = vec![0u8; out_h as usize * stride];
        for (y, row) in self.rows.iter().enumerate() {
            let py = y / scale as usize;
            let off = py * stride + 1;
            for &(a, b) in row {
                let x0 = (a / scale) as usize;
                let x1 = ((b - 1) / scale) as usize;
                raw[off + x0..=off + x1].fill(255);
            }
        }
        crate::formats::png::grey_png(out_w, out_h, &raw)
    }

    /// The whole layer as a 0/255 bitmap (tests and small analysis layers only).
    pub fn to_bitmap(&self) -> Vec<u8> {
        let mut px = vec![0u8; self.width as usize * self.height as usize];
        for (y, row) in self.rows.iter().enumerate() {
            let base = y * self.width as usize;
            for &(a, b) in row {
                px[base + a as usize..base + b as usize].fill(255);
            }
        }
        px
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spans_merge_and_runs_cover_everything() {
        let mut l = Layer::new(10, 3);
        l.set_span(0, 2, 4);
        l.set_span(0, 4, 6);
        l.set_span(1, 0, 9);
        l.set_span(2, -5, 0);
        l.normalize();
        assert_eq!(l.row(0), &[(2, 7)]);
        assert_eq!(l.count_on(), 5 + 10 + 1);
        let runs = l.runs();
        assert_eq!(runs.iter().map(|r| r.length).sum::<u64>(), 30);
        // a filled span ending a row and one starting the next stay two runs, as in Python
        assert_eq!(runs[3], Run { length: 10, value: 255 });
        assert_eq!(runs[4], Run { length: 1, value: 255 });
    }

    #[test]
    fn disk_matches_python() {
        let mut l = Layer::new(20, 20);
        l.add_disk(10, 10, 3);
        l.normalize();
        // Python: dx = floor(sqrt(r^2 - dy^2)) -> rows 7..13 with half-widths 0,2,2,3,2,2,0
        let widths: Vec<u32> = (7..14).map(|y| l.row(y).iter().map(|s| s.1 - s.0).sum()).collect();
        assert_eq!(widths, vec![1, 5, 5, 7, 5, 5, 1]);
    }
}
