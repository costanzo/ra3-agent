use super::unit_command::MoveTarget;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CameraFocus {
    pub match_id: Uuid,
    pub target: MoveTarget,
}
