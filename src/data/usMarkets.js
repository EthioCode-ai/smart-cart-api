// src/data/usMarkets.js
// ============================================================
// THE MAJOR US MARKETS, AS A FIXED LIST.
//
// WHY NOT DERIVED FROM OUR OWN STORES
// Clustering what we hold answers "where have we been", which is a different
// question from "where could we go". Our stores cluster into four places
// only because the app has been opened in four places; a dropdown built from
// that can never offer a market we have not already stumbled into.
//
// So this is the country, not our footprint. Each market carries a centre
// and a typical radius, and the dashboard annotates it with how much of it
// we actually cover - which makes the gap visible instead of invisible.
//
// Metro areas, ordered roughly by population. `radius` is a sensible default
// for the dashboard slider: how far out the built-up area generally runs,
// not a legal boundary.
// ============================================================

const US_MARKETS = [
  { id: 'nyc', name: 'New York', state: 'NY', lat: 40.7128, lng: -74.0060, radius: 40 },
  { id: 'lax', name: 'Los Angeles', state: 'CA', lat: 34.0522, lng: -118.2437, radius: 40 },
  { id: 'chi', name: 'Chicago', state: 'IL', lat: 41.8781, lng: -87.6298, radius: 35 },
  { id: 'dfw', name: 'Dallas–Fort Worth', state: 'TX', lat: 32.7767, lng: -96.7970, radius: 40 },
  { id: 'hou', name: 'Houston', state: 'TX', lat: 29.7604, lng: -95.3698, radius: 40 },
  { id: 'dc', name: 'Washington', state: 'DC', lat: 38.9072, lng: -77.0369, radius: 35 },
  { id: 'phl', name: 'Philadelphia', state: 'PA', lat: 39.9526, lng: -75.1652, radius: 35 },
  { id: 'atl', name: 'Atlanta', state: 'GA', lat: 33.7490, lng: -84.3880, radius: 40 },
  { id: 'mia', name: 'Miami', state: 'FL', lat: 25.7617, lng: -80.1918, radius: 35 },
  { id: 'phx', name: 'Phoenix', state: 'AZ', lat: 33.4484, lng: -112.0740, radius: 35 },
  { id: 'bos', name: 'Boston', state: 'MA', lat: 42.3601, lng: -71.0589, radius: 30 },
  { id: 'sfo', name: 'San Francisco', state: 'CA', lat: 37.7749, lng: -122.4194, radius: 30 },
  { id: 'sjc', name: 'San Jose', state: 'CA', lat: 37.3382, lng: -121.8863, radius: 25 },
  { id: 'det', name: 'Detroit', state: 'MI', lat: 42.3314, lng: -83.0458, radius: 35 },
  { id: 'sea', name: 'Seattle', state: 'WA', lat: 47.6062, lng: -122.3321, radius: 30 },
  { id: 'msp', name: 'Minneapolis–St Paul', state: 'MN', lat: 44.9778, lng: -93.2650, radius: 30 },
  { id: 'san', name: 'San Diego', state: 'CA', lat: 32.7157, lng: -117.1611, radius: 30 },
  { id: 'tpa', name: 'Tampa', state: 'FL', lat: 27.9506, lng: -82.4572, radius: 30 },
  { id: 'den', name: 'Denver', state: 'CO', lat: 39.7392, lng: -104.9903, radius: 30 },
  { id: 'stl', name: 'St Louis', state: 'MO', lat: 38.6270, lng: -90.1994, radius: 30 },
  { id: 'bal', name: 'Baltimore', state: 'MD', lat: 39.2904, lng: -76.6122, radius: 25 },
  { id: 'clt', name: 'Charlotte', state: 'NC', lat: 35.2271, lng: -80.8431, radius: 30 },
  { id: 'orl', name: 'Orlando', state: 'FL', lat: 28.5383, lng: -81.3792, radius: 30 },
  { id: 'sat', name: 'San Antonio', state: 'TX', lat: 29.4241, lng: -98.4936, radius: 30 },
  { id: 'pdx', name: 'Portland', state: 'OR', lat: 45.5152, lng: -122.6784, radius: 30 },
  { id: 'sac', name: 'Sacramento', state: 'CA', lat: 38.5816, lng: -121.4944, radius: 30 },
  { id: 'pit', name: 'Pittsburgh', state: 'PA', lat: 40.4406, lng: -79.9959, radius: 30 },
  { id: 'lvs', name: 'Las Vegas', state: 'NV', lat: 36.1699, lng: -115.1398, radius: 25 },
  { id: 'cin', name: 'Cincinnati', state: 'OH', lat: 39.1031, lng: -84.5120, radius: 30 },
  { id: 'kc', name: 'Kansas City', state: 'MO', lat: 39.0997, lng: -94.5786, radius: 30 },
  { id: 'cmh', name: 'Columbus', state: 'OH', lat: 39.9612, lng: -82.9988, radius: 30 },
  { id: 'ind', name: 'Indianapolis', state: 'IN', lat: 39.7684, lng: -86.1581, radius: 30 },
  { id: 'cle', name: 'Cleveland', state: 'OH', lat: 41.4993, lng: -81.6944, radius: 30 },
  { id: 'nsh', name: 'Nashville', state: 'TN', lat: 36.1627, lng: -86.7816, radius: 30 },
  { id: 'vb', name: 'Virginia Beach–Norfolk', state: 'VA', lat: 36.8529, lng: -75.9780, radius: 30 },
  { id: 'pvd', name: 'Providence', state: 'RI', lat: 41.8240, lng: -71.4128, radius: 25 },
  { id: 'mke', name: 'Milwaukee', state: 'WI', lat: 43.0389, lng: -87.9065, radius: 25 },
  { id: 'jax', name: 'Jacksonville', state: 'FL', lat: 30.3322, lng: -81.6557, radius: 30 },
  { id: 'okc', name: 'Oklahoma City', state: 'OK', lat: 35.4676, lng: -97.5164, radius: 30 },
  { id: 'rdu', name: 'Raleigh–Durham', state: 'NC', lat: 35.7796, lng: -78.6382, radius: 30 },
  { id: 'mem', name: 'Memphis', state: 'TN', lat: 35.1495, lng: -90.0490, radius: 30 },
  { id: 'ric', name: 'Richmond', state: 'VA', lat: 37.5407, lng: -77.4360, radius: 25 },
  { id: 'lou', name: 'Louisville', state: 'KY', lat: 38.2527, lng: -85.7585, radius: 25 },
  { id: 'nol', name: 'New Orleans', state: 'LA', lat: 29.9511, lng: -90.0715, radius: 25 },
  { id: 'slc', name: 'Salt Lake City', state: 'UT', lat: 40.7608, lng: -111.8910, radius: 30 },
  { id: 'hfd', name: 'Hartford', state: 'CT', lat: 41.7658, lng: -72.6734, radius: 25 },
  { id: 'bna', name: 'Buffalo', state: 'NY', lat: 42.8864, lng: -78.8784, radius: 25 },
  { id: 'bir', name: 'Birmingham', state: 'AL', lat: 33.5186, lng: -86.8104, radius: 25 },
  { id: 'roc', name: 'Rochester', state: 'NY', lat: 43.1566, lng: -77.6088, radius: 25 },
  { id: 'gsp', name: 'Greenville', state: 'SC', lat: 34.8526, lng: -82.3940, radius: 25 },
  { id: 'tus', name: 'Tucson', state: 'AZ', lat: 32.2226, lng: -110.9747, radius: 25 },
  { id: 'hon', name: 'Honolulu', state: 'HI', lat: 21.3069, lng: -157.8583, radius: 20 },
  { id: 'tul', name: 'Tulsa', state: 'OK', lat: 36.1540, lng: -95.9928, radius: 25 },
  { id: 'fre', name: 'Fresno', state: 'CA', lat: 36.7378, lng: -119.7871, radius: 25 },
  { id: 'bri', name: 'Bridgeport', state: 'CT', lat: 41.1865, lng: -73.1952, radius: 20 },
  { id: 'wor', name: 'Worcester', state: 'MA', lat: 42.2626, lng: -71.8023, radius: 25 },
  { id: 'abq', name: 'Albuquerque', state: 'NM', lat: 35.0844, lng: -106.6504, radius: 25 },
  { id: 'oma', name: 'Omaha', state: 'NE', lat: 41.2565, lng: -95.9345, radius: 25 },
  { id: 'alb', name: 'Albany', state: 'NY', lat: 42.6526, lng: -73.7562, radius: 25 },
  { id: 'nhv', name: 'New Haven', state: 'CT', lat: 41.3083, lng: -72.9279, radius: 20 },
  { id: 'bak', name: 'Bakersfield', state: 'CA', lat: 35.3733, lng: -119.0187, radius: 25 },
  { id: 'kno', name: 'Knoxville', state: 'TN', lat: 35.9606, lng: -83.9207, radius: 25 },
  { id: 'gnb', name: 'Greensboro', state: 'NC', lat: 36.0726, lng: -79.7920, radius: 25 },
  { id: 'oxn', name: 'Oxnard–Ventura', state: 'CA', lat: 34.1975, lng: -119.1771, radius: 20 },
  { id: 'bat', name: 'Baton Rouge', state: 'LA', lat: 30.4515, lng: -91.1871, radius: 25 },
  { id: 'elp', name: 'El Paso', state: 'TX', lat: 31.7619, lng: -106.4850, radius: 25 },
  { id: 'mcl', name: 'McAllen', state: 'TX', lat: 26.2034, lng: -98.2300, radius: 25 },
  { id: 'dyt', name: 'Dayton', state: 'OH', lat: 39.7589, lng: -84.1916, radius: 25 },
  { id: 'cae', name: 'Columbia', state: 'SC', lat: 34.0007, lng: -81.0348, radius: 25 },
  { id: 'chs', name: 'Charleston', state: 'SC', lat: 32.7765, lng: -79.9311, radius: 25 },
  { id: 'grr', name: 'Grand Rapids', state: 'MI', lat: 42.9634, lng: -85.6681, radius: 25 },
  { id: 'boi', name: 'Boise', state: 'ID', lat: 43.6150, lng: -116.2023, radius: 25 },
  { id: 'lit', name: 'Little Rock', state: 'AR', lat: 34.7465, lng: -92.2896, radius: 25 },
  // Home market. Smaller than the rest and listed because it is the one we
  // actually operate in.
  { id: 'nwa', name: 'Northwest Arkansas', state: 'AR', lat: 36.3100, lng: -94.1800, radius: 25 },
  { id: 'des', name: 'Des Moines', state: 'IA', lat: 41.5868, lng: -93.6250, radius: 25 },
  { id: 'spo', name: 'Spokane', state: 'WA', lat: 47.6588, lng: -117.4260, radius: 25 },
  { id: 'mad', name: 'Madison', state: 'WI', lat: 43.0731, lng: -89.4012, radius: 20 },
  { id: 'wic', name: 'Wichita', state: 'KS', lat: 37.6872, lng: -97.3301, radius: 20 },
  { id: 'tol', name: 'Toledo', state: 'OH', lat: 41.6528, lng: -83.5379, radius: 20 },
  { id: 'cha', name: 'Chattanooga', state: 'TN', lat: 35.0456, lng: -85.3097, radius: 20 },
  { id: 'syr', name: 'Syracuse', state: 'NY', lat: 43.0481, lng: -76.1474, radius: 20 },
  { id: 'cos', name: 'Colorado Springs', state: 'CO', lat: 38.8339, lng: -104.8214, radius: 20 },
  { id: 'cha2', name: 'Charleston', state: 'WV', lat: 38.3498, lng: -81.6326, radius: 20 },
  { id: 'lan', name: 'Lansing', state: 'MI', lat: 42.7325, lng: -84.5555, radius: 20 },
  { id: 'sav', name: 'Savannah', state: 'GA', lat: 32.0809, lng: -81.0912, radius: 20 },
  { id: 'rno', name: 'Reno', state: 'NV', lat: 39.5296, lng: -119.8138, radius: 20 },
  { id: 'fay', name: 'Fayetteville', state: 'NC', lat: 35.0527, lng: -78.8784, radius: 20 },
  { id: 'hun', name: 'Huntsville', state: 'AL', lat: 34.7304, lng: -86.5861, radius: 20 },
  { id: 'spr', name: 'Springfield', state: 'MO', lat: 37.2090, lng: -93.2923, radius: 20 },
  { id: 'aus', name: 'Austin', state: 'TX', lat: 30.2672, lng: -97.7431, radius: 30 },
  { id: 'anc', name: 'Anchorage', state: 'AK', lat: 61.2181, lng: -149.9003, radius: 20 },
  { id: 'por', name: 'Portland', state: 'ME', lat: 43.6591, lng: -70.2568, radius: 20 },
  { id: 'bur', name: 'Burlington', state: 'VT', lat: 44.4759, lng: -73.2121, radius: 20 },
  { id: 'sio', name: 'Sioux Falls', state: 'SD', lat: 43.5446, lng: -96.7311, radius: 20 },
  { id: 'far', name: 'Fargo', state: 'ND', lat: 46.8772, lng: -96.7898, radius: 20 },
  { id: 'bil', name: 'Billings', state: 'MT', lat: 45.7833, lng: -108.5007, radius: 20 },
  { id: 'che', name: 'Cheyenne', state: 'WY', lat: 41.1400, lng: -104.8202, radius: 20 },
  { id: 'jac', name: 'Jackson', state: 'MS', lat: 32.2988, lng: -90.1848, radius: 20 },
  { id: 'ptb', name: 'Providence–New Bedford', state: 'MA', lat: 41.6362, lng: -70.9342, radius: 20 },
  { id: 'har', name: 'Harrisburg', state: 'PA', lat: 40.2732, lng: -76.8867, radius: 20 },
  { id: 'all', name: 'Allentown', state: 'PA', lat: 40.6023, lng: -75.4714, radius: 20 },
  { id: 'akr', name: 'Akron', state: 'OH', lat: 41.0814, lng: -81.5190, radius: 20 },
  { id: 'wpb', name: 'West Palm Beach', state: 'FL', lat: 26.7153, lng: -80.0534, radius: 25 },
  { id: 'cap', name: 'Cape Coral–Fort Myers', state: 'FL', lat: 26.5629, lng: -81.9495, radius: 25 },
  { id: 'sas', name: 'Sarasota', state: 'FL', lat: 27.3364, lng: -82.5307, radius: 20 },
  { id: 'lkl', name: 'Lakeland', state: 'FL', lat: 28.0395, lng: -81.9498, radius: 20 },
  { id: 'stk', name: 'Stockton', state: 'CA', lat: 37.9577, lng: -121.2908, radius: 20 },
  { id: 'mod', name: 'Modesto', state: 'CA', lat: 37.6391, lng: -120.9969, radius: 20 },
  { id: 'rsd', name: 'Riverside–San Bernardino', state: 'CA', lat: 33.9533, lng: -117.3962, radius: 35 },
  { id: 'vis', name: 'Visalia', state: 'CA', lat: 36.3302, lng: -119.2921, radius: 20 },
  { id: 'san2', name: 'Santa Rosa', state: 'CA', lat: 38.4404, lng: -122.7141, radius: 20 },
  { id: 'eug', name: 'Eugene', state: 'OR', lat: 44.0521, lng: -123.0868, radius: 20 },
  { id: 'tac', name: 'Tacoma', state: 'WA', lat: 47.2529, lng: -122.4443, radius: 20 },
  { id: 'prv', name: 'Provo', state: 'UT', lat: 40.2338, lng: -111.6585, radius: 20 },
  { id: 'ogd', name: 'Ogden', state: 'UT', lat: 41.2230, lng: -111.9738, radius: 20 },
  { id: 'lub', name: 'Lubbock', state: 'TX', lat: 33.5779, lng: -101.8552, radius: 20 },
  { id: 'cor', name: 'Corpus Christi', state: 'TX', lat: 27.8006, lng: -97.3964, radius: 20 },
  { id: 'amr', name: 'Amarillo', state: 'TX', lat: 35.2220, lng: -101.8313, radius: 20 },
  { id: 'wac', name: 'Waco', state: 'TX', lat: 31.5493, lng: -97.1467, radius: 20 },
  { id: 'kil', name: 'Killeen', state: 'TX', lat: 31.1171, lng: -97.7278, radius: 20 },
  { id: 'brn', name: 'Brownsville', state: 'TX', lat: 25.9017, lng: -97.4975, radius: 20 },
  { id: 'mob', name: 'Mobile', state: 'AL', lat: 30.6954, lng: -88.0399, radius: 20 },
  { id: 'mtg', name: 'Montgomery', state: 'AL', lat: 32.3668, lng: -86.3000, radius: 20 },
  { id: 'aug', name: 'Augusta', state: 'GA', lat: 33.4735, lng: -82.0105, radius: 20 },
  { id: 'eva', name: 'Evansville', state: 'IN', lat: 37.9716, lng: -87.5711, radius: 20 },
  { id: 'fwa', name: 'Fort Wayne', state: 'IN', lat: 41.0793, lng: -85.1394, radius: 20 },
  { id: 'pea', name: 'Peoria', state: 'IL', lat: 40.6936, lng: -89.5890, radius: 20 },
  { id: 'rfd', name: 'Rockford', state: 'IL', lat: 42.2711, lng: -89.0940, radius: 20 },
  { id: 'spi', name: 'Springfield', state: 'IL', lat: 39.7817, lng: -89.6501, radius: 20 },
  { id: 'cdr', name: 'Cedar Rapids', state: 'IA', lat: 41.9779, lng: -91.6656, radius: 20 },
  { id: 'dul', name: 'Duluth', state: 'MN', lat: 46.7867, lng: -92.1005, radius: 20 },
  { id: 'grb', name: 'Green Bay', state: 'WI', lat: 44.5133, lng: -88.0133, radius: 20 },
  { id: 'top', name: 'Topeka', state: 'KS', lat: 39.0473, lng: -95.6752, radius: 20 },
  { id: 'lin', name: 'Lincoln', state: 'NE', lat: 40.8136, lng: -96.7026, radius: 20 },
  { id: 'vjo', name: 'Vallejo–Fairfield', state: 'CA', lat: 38.2494, lng: -122.1794, radius: 20 },
  // Napa sits about 7 miles from the Vallejo-Fairfield centre, so an
  // 18-mile radius swallowed most of that market's stores and counted
  // them twice. Napa city is small; 10 keeps it to Napa.
  { id: 'npa', name: 'Napa', state: 'CA', lat: 38.2975, lng: -122.2869, radius: 10 },
];

/** Miles between two points. Good enough at metro scale. */
function milesBetween(a, b) {
  const dLat = (a.lat - b.lat) * 69;
  const dLng = (a.lng - b.lng) * 69 * Math.cos(((a.lat + b.lat) / 2) * (Math.PI / 180));
  return Math.sqrt(dLat * dLat + dLng * dLng);
}

const byId = new Map(US_MARKETS.map((m) => [m.id, m]));

module.exports = { US_MARKETS, byId, milesBetween };
