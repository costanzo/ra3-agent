#[derive(Debug)]
pub struct MapTerrain {
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub step: u32,
    pub columns: u32,
    pub rows: u32,
    pub water_height: Option<f32>,
    pub elevations: Vec<f32>,
    pub preview: Option<Vec<u8>>,
}
