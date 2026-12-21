#[cfg(any(windows, test))]
pub(crate) mod allied_abilities;
pub(crate) mod buildings;
#[cfg(any(windows, test))]
pub(crate) mod production;
#[cfg(any(windows, test))]
pub(crate) mod protocols;
pub(crate) mod units;

impl crate::model::ProductionOption {
    pub fn name(self) -> Option<&'static str> {
        if self.structure {
            buildings::name(self.template_hash)
        } else {
            units::name(self.template_hash)
        }
    }
}
