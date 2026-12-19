"""Diagnostic only. Pass the original release MP4. Manual title corners at 15s (development) or 70s (pass 70 as second argument).
Compare a rotated rectangle and a projective crop with system Tesseract.
Requires ffmpeg, Python OpenCV and numpy. No images or models shipped.
"""
import subprocess
import sys
import cv2
import numpy as np

# name, left centre, right centre, left and right text band heights
labels = [
    ("Sulfur Falls", 102,69,235,68,26,26),
    ("Graven Cairns",108,158,270,158,27,27),
    ("Bulk Up",77,262,190,258,27,26),
    ("Island",82,376,175,373,28,27),
    ("Psychotic Fury",74,487,250,475,29,28),
    ("Island",677,46,760,51,28,27),
    ("Swamp",662,171,770,173,27,27),
    ("Twinferno",662,323,790,319,27,26),
    ("Darksteel Sentinel",653,449,865,441,28,27),
    ("Shipwreck Marsh",645,594,840,577,28,27),
    ("Mountain",74,725,200,716,28,27),
    ("Command Tower",656,700,860,685,27,26),
    ("Nowhere to Run",671,817,860,805,28,26),
    ("Rogue's Passage",91,971,280,964,28,27),
    ("Fungal Fortitude",689,931,890,927,28,27),
    ("Leap",108,1092,184,1091,27,27),
    ("Island",683,1043,780,1041,27,27),
    ("Abrade",105,1214,210,1207,27,26),
    ("Archmage Emeritus",690,1159,911,1156,28,27),
]
second = sys.argv[2] if len(sys.argv)>2 else '15'
if second == '70':
    labels = [
        ('Crumbling Necropolis',343,69,665,80,37,35),
        ('Talisman of Creativity',327,382,652,392,37,36),
        ('Izzet Signet',370,537,562,549,37,36),
        ('Invoke Calamity',338,726,587,745,37,36),
        ('Island',322,884,441,885,37,36),
        ("Rogue's Passage",1115,68,1351,69,37,36),
        ('Leap',1130,231,1230,235,37,36),
        ('Abrade',1117,396,1244,394,37,36),
        ('Swamp',1058,550,1180,547,37,36),
        ('Mountain',1037,680,1190,677,37,36),
        ('Nightscape Familiar',1011,844,1302,826,37,36),
        ('Underground River',1047,990,1330,997,37,36),
    ]
raw = subprocess.check_output(['ffmpeg','-loglevel','error','-ss',second,'-i',sys.argv[1],
                               '-frames:v','1','-f','image2pipe','-vcodec','png','-'])
frame = cv2.imdecode(np.frombuffer(raw,np.uint8),1)
if second == '70':
    frame = cv2.rotate(frame,cv2.ROTATE_90_COUNTERCLOCKWISE)
for project in [False, True]:
    ok = 0
    for name,x,y,u,v,a,b in labels:
        w = round(48*(u-x)/(a+b)*2)
        if project:
            pts = np.float32([[x,y-a/2],[u,v-b/2],[u,v+b/2],[x,y+a/2]])
        else:
            dx,dy = np.array([y-v,u-x]) * ((a+b)/4/np.hypot(u-x,v-y))
            pts = np.float32([[x-dx,y-dy],[u-dx,v-dy],[u+dx,v+dy],[x+dx,y+dy]])
        H = cv2.getPerspectiveTransform(pts,np.float32([[0,0],[w,0],[w,48],[0,48]]))
        img = cv2.warpPerspective(frame,H,(w,48))
        read = subprocess.check_output(['tesseract','stdin','stdout','--psm','7'],
                                       input=cv2.imencode('.png',img)[1].tobytes()).decode().strip()
        if read == name:
            ok += 1
        else:
            print(name,repr(read))
    print('projective' if project else 'rotated',ok,len(labels))
