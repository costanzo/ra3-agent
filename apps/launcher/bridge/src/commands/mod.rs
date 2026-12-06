mod dispatcher;
mod errors;
mod service;
#[cfg(windows)]
pub(crate) mod validation;

pub(crate) use dispatcher::Controls;
#[cfg(windows)]
pub(crate) use dispatcher::{InputRequest, Request};
pub(crate) use errors::{Failure, Reason};
pub(crate) use service::CommandService;

use crate::api::{hud, production};
use ra3_agent_game::{Click, UnitOrder};

#[derive(Debug, PartialEq)]
pub enum Input {
    Hud(hud::Action),
    Clicks(Vec<Click>),
    Unit {
        unit_id: u32,
        order: UnitOrder,
    },
    Production {
        building_id: String,
        action: production::Action,
    },
}
