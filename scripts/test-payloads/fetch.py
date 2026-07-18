import json, urllib.request, urllib.parse, os, io
from PIL import Image
UA = {'User-Agent':'SynthSightCorpusBuilder/1.0 (research test corpus; tpingouin@gmail.com)'}
OUT = r"C:/Users/tping/Documents/vibe_coding_test/scripts/test-payloads"
os.makedirs(OUT, exist_ok=True)

JOBS = {
 "masterwork_vermeer_milkmaid.jpg": "Johannes Vermeer - Het melkmeisje - Google Art Project.jpg",
 "masterwork_hokusai_great_wave.jpg": "The Great Wave off Kanagawa.jpg",
 "masterwork_caravaggio_calling_st_matthew.jpg": "Caravaggio - La vocazione di San Matteo.jpg",
 "tension_degas_in_a_cafe_absinthe.jpg": "Edgar Degas - In a Café - Google Art Project 2.jpg",
 "tension_turner_rain_steam_speed.jpg": "Turner - Rain, Steam and Speed - National Gallery file.jpg",
 "abstract_malevich_white_on_white.jpg": "Kazimir Malevich - 'Suprematist Composition- White on White', oil on canvas, 1918, Museum of Modern Art.jpg",
 "minimal_malevich_black_square.jpg": "Kazimir Malevich, 1915, Black Suprematic Square, oil on linen canvas, 79.5 x 79.5 cm, Tretyakov Gallery, Moscow.jpg",
 "busy_bruegel_netherlandish_proverbs.jpg": "Pieter Brueghel the Elder - The Dutch Proverbs - Google Art Project.jpg",
 "busy_hongkong_skyline_photo.jpg": "Hong Kong Skyline Restitch - Dec 2007.jpg",
 "pair_photo_eiffel_tower.jpg": "Tour Eiffel Wikimedia Commons.jpg",
 "pair_real_engraving_lepere_eiffel.jpg": "Auguste-Louis Lepère, La Tour Eiffel, 1889.jpg",
}
meta = {}
titles = list(JOBS.values())
q = "https://commons.wikimedia.org/w/api.php?" + urllib.parse.urlencode({
  'action':'query','format':'json','prop':'imageinfo','iiprop':'url|size|extmetadata',
  'iiurlwidth':'1400','titles':'|'.join('File:'+t for t in titles)})
r = json.load(urllib.request.urlopen(urllib.request.Request(q, headers=UA)))
bytitle = {}
for pid,p in r['query']['pages'].items():
    if 'imageinfo' in p: bytitle[p['title'][5:]] = p['imageinfo'][0]

for fname, title in JOBS.items():
    ii = bytitle.get(title)
    if not ii:
        print("!! UNRESOLVED", title); continue
    url = ii.get('thumburl') or ii['url']
    data = urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=120).read()
    path = os.path.join(OUT, fname)
    with open(path,'wb') as f: f.write(data)
    im = Image.open(path); im.load()
    em = ii.get('extmetadata',{})
    meta[fname] = {
      'commons_title': title,
      'license': em.get('LicenseShortName',{}).get('value','?'),
      'artist': em.get('Artist',{}).get('value','?')[:200],
      'descurl': ii.get('descriptionurl',''),
      'size': f"{im.size[0]}x{im.size[1]}", 'mode': im.mode, 'bytes': len(data),
    }
    print(f"OK {fname:52s} {im.size[0]:5d}x{im.size[1]:<5d} {im.mode} {len(data)/1024:7.0f}KB  {meta[fname]['license']}")
json.dump(meta, open(os.path.join(OUT,'_sources.json'),'w'), indent=1)
