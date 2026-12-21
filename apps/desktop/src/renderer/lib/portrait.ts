import buildings from '../../../assets/building-portrait-map.json';
import templates from '../../../assets/portrait-templates.json';
import units from '../../../assets/unit-portrait-map.json';

const portraits = new Map<string, string>();
// Campaign objects can be referred to by their short art name, e.g. JapanCommandHQ.
for (const name of Object.keys(templates)) {
  portraits.set(name.slice('Portrait_'.length).toLowerCase(), name);
}
for (const [portrait, objects] of Object.entries(templates)) {
  for (const [id, template] of Object.entries(objects)) {
    portraits.set(id.toLowerCase(), portrait);
    portraits.set(template.toLowerCase(), portrait);
  }
}
// Keep launcher variants and demo names that aren't in the WorldBuilder streams.
for (const [id, portrait] of Object.entries({ ...units, ...buildings })) {
  portraits.set(id.toLowerCase(), portrait);
}

export function portraitName(typeId: string, weaponMode?: string | null) {
  const name = portraits.get(typeId.toLowerCase());
  if (name === units.MechaTengu && weaponMode === '战机形态') return units.JetTengu;
  if (name === units['0x6E8C5FFF'] && weaponMode === '直升机形态') return units.ChopperVX;
  if (name === units['0xB142DEC6'] && weaponMode === '天翼形态') return units.SkyWing;
  return name;
}
