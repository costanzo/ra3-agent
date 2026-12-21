use serde::Serialize;

#[derive(Serialize)]
pub struct Receipt {
    pub sequence: u64,
}
