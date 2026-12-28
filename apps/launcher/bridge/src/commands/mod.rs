#[cfg(any(windows, test))]
mod dispatcher;
mod errors;
mod service;
#[cfg(any(windows, test))]
pub(crate) mod validation;

#[cfg(windows)]
pub(crate) use dispatcher::{CameraRequest, InputRequest};
#[cfg(any(windows, test))]
pub(crate) use dispatcher::{Controls, Request};
pub(crate) use errors::Reason;
pub(crate) use service::CommandService;

use crate::api::production;
use ra3_agent_game::UnitOrder;

#[derive(Debug, PartialEq)]
pub enum Input {
    SelectProtocol {
        protocol_id: u32,
    },
    Unload {
        unit_id: u32,
    },
    Unit {
        unit_id: u32,
        order: UnitOrder,
    },
    Production {
        building_id: String,
        action: production::Action,
    },
}
