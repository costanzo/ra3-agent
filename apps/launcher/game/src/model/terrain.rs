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
    pub landmarks: Option<MapLandmarks>,
    pub preview: Option<Vec<u8>>,
}

#[derive(Debug, Default)]
pub struct MapLandmarks {
    pub starts: Vec<(u8, [f32; 2])>,
    pub ore_nodes: Vec<([f32; 2], f32)>,
}
