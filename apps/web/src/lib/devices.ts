const modules: Record<string, string> = {
  irrigation: 'Bewässerung',
  lighting: 'Licht',
  climate: 'Klima',
  nutrients: 'Nährstoffe',
};
const features: Record<string, string> = {
  pump: 'Pumpe',
  moisture: 'Bodenfeuchte',
  water_level: 'Wasserstand',
  light: 'Licht',
  temperature: 'Temperatur',
  humidity: 'Luftfeuchtigkeit',
  ec: 'EC',
  ph: 'pH',
};

export function deviceLabel(type: string) {
  const [module, feature] = type.split('.');
  const label = modules[module];
  if (!label) return type;
  const detail = features[feature] ?? feature;
  return detail && detail !== label ? `${label} · ${detail}` : label;
}
