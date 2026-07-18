import numpy as np, os
from PIL import Image, ImageFilter, ImageDraw
OUT = r"C:/Users/tping/Documents/vibe_coding_test/scripts/test-payloads"
rng = np.random.default_rng(20260717)

def save(a, name):
    Image.fromarray(np.clip(a,0,255).astype('uint8')).save(os.path.join(OUT,name))
    print('wrote', name)

# ---------- 1. Rothko-like colour field ----------
H,W = 1200, 900
y,x = np.mgrid[0:H,0:W].astype(np.float32)
img = np.zeros((H,W,3), np.float32)
img[:,:] = np.array([122,26,18], np.float32)          # deep maroon ground
def soft_rect(img, cx, cy, w, h, color, feather=40):
    d = np.maximum(np.abs(x-cx)/ (w/2), np.abs(y-cy)/(h/2))
    m = np.clip((1.0-d)*(w/2)/feather, 0, 1)[...,None]
    return img*(1-m) + np.array(color,np.float32)*m
img = soft_rect(img, W/2, H*0.30, W*0.74, H*0.34, [214,86,28], 45)   # orange block
img = soft_rect(img, W/2, H*0.70, W*0.74, H*0.30, [168,38,30], 45)   # red block
img += rng.normal(0, 4.0, img.shape)                                  # canvas grain
img = np.asarray(Image.fromarray(np.clip(img,0,255).astype('uint8')).filter(ImageFilter.GaussianBlur(3)), np.float32)
save(img, "abstract_rothko_like_colorfield_SYNTH.png")

# ---------- 2. Deliberately BAD image ----------
H,W = 1000, 1000
base = np.zeros((H,W,3), np.float32)
yy,xx = np.mgrid[0:H,0:W].astype(np.float32)
base[:,:] = np.array([104,96,82], np.float32)                      # muddy olive-grey ground
base += rng.normal(0, 18, base.shape)                              # noise grime
im = Image.fromarray(np.clip(base,0,255).astype('uint8')); d = ImageDraw.Draw(im)
for _ in range(140):                                               # chaotic clutter, all muddy
    x0,y0 = rng.integers(0,W,2); s = rng.integers(20,150)
    c = tuple(int(v) for v in (rng.integers(60,130,3)))            # low-sat browns/greys
    if rng.random()<0.5: d.rectangle([x0,y0,x0+s,y0+s], fill=c)
    else: d.ellipse([x0,y0,x0+s,y0+s], fill=c)
a = np.asarray(im, np.float32)
a = a*0.45 + np.array([110,100,86],np.float32)*0.55                # wash out -> mud
cx,cy = W/2, H/2                                                   # DEAD-CENTRE subject
r = np.sqrt((xx-cx)**2 + (yy-cy)**2)
subj = np.clip(1-(r-150)/12, 0, 1)[...,None]
a = a*(1-subj) + np.array([96,88,74],np.float32)*subj
blow = np.clip(1-(np.sqrt((xx-cx-70)**2+(yy-cy-60)**2)-95)/8, 0, 1)[...,None]
a = a*(1-blow) + np.array([255,255,255],np.float32)*blow           # BLOWN highlight, clipped
glare = np.clip(1-(np.sqrt((xx-W*0.78)**2+(yy-H*0.20)**2)-110)/10,0,1)[...,None]
a = a*(1-glare) + 255.0*glare
save(a, "bad_muddy_centered_blown_SYNTH.png")

# ---------- 3. Pure gradient control ----------
H,W = 900, 1200
g = np.linspace(15, 240, W, dtype=np.float32)[None,:].repeat(H,0)
save(np.dstack([g,g,g]), "control_gradient_SYNTH.png")

# ---------- 4. Solid colour control ----------
save(np.full((900,900,3), np.array([37,84,163], np.float32)), "control_solid_color_SYNTH.png")
