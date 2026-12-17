// The five battlefields. Maps are drawn from OpenStreetMap (see README, "Battlefields").
export const PLACES = [
  { id: 'bratislava', name: { sk: 'Bitka o Bratislavu', en: 'Battle of Bratislava' }, water: { sk: 'Dunaj', en: 'Danube' }, bridge: 'Starý most',
    roomNames: ['Zimný prístav', 'Karloveská zátoka', 'Devín', 'Čunovo', 'Sihoť', 'Lido', 'Pálenisko', 'Kopáč', 'Vodárenské múzeum', 'Eurovea', 'Prístavný most', 'Starý most', 'Ovsište', 'Jarovce', 'Rusovce', 'Draždiak'] },
  { id: 'liptov', name: { sk: 'Bitka o Liptov', en: 'Battle of Liptov' }, water: { sk: 'Liptovská Mara', en: 'Liptovská Mara' },
    roomNames: ['Ráztoky', 'Paludza', 'Sv. Mara', 'Vlachy', 'Bobrovník', 'Liptovská Sielnica', 'Liptovský Trnovec', 'Liptovské Matiašovce', 'Parížovce', 'Dechtáre', 'Prosiek'] },
  { id: 'zemplin', name: { sk: 'Bitka o Zemplín', en: 'Battle of Zemplín' }, water: { sk: 'Zemplínska šírava', en: 'Zemplínska šírava' },
    roomNames: ['Kaluža', 'Klokočov', 'Kusín', 'Hôrka', 'Medvedia hora', 'Jasenov', 'Vinné', 'Lúčky', 'Hnojné', 'Malé Zalužice', 'Biela hora'] },
  { id: 'hron', name: { sk: 'Bitka o Banskú Bystricu', en: 'Battle of Banská Bystrica' }, water: { sk: 'Hron', en: 'Hron' },
    roomNames: ['Radvaň', 'Urpín', 'Sásová', 'Fončorda', 'Rudlová', 'Kráľová', 'Podlavice', 'Uhlisko', 'Iliaš', 'Pamätník SNP'] },
  { id: 'tatry', name: { sk: 'Bitka o Tatry', en: 'Battle of Tatry' }, water: { sk: 'Štrbské pleso', en: 'Štrbské pleso' },
    roomNames: ['Solisko', 'Patria', 'Mlynická dolina', 'Furkotská dolina', 'Kriváň', 'Popradské pleso', 'Nové Štrbské pleso', 'Jamské pleso', 'Skokanské mostíky'] },
];
export const DEFAULT_PLACE = 'bratislava';
export const placeById = (id) => PLACES.find((p) => p.id === id) || PLACES[0];
export const validPlace = (id) => (PLACES.some((p) => p.id === id) ? id : DEFAULT_PLACE);
