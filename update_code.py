"""Copy the tracker's code into this cloud project (run on the PC before `git push`).

    py -3 update_code.py
"""
import os
import shutil

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.dirname(HERE)
# Windows-only parts (hotkey, overlay windows) are not needed in the cloud
SKIP = {"hotkey.py", "overlay.py", "__pycache__"}

dst = os.path.join(HERE, "tracker")
if os.path.isdir(dst):
    shutil.rmtree(dst)
shutil.copytree(os.path.join(SRC, "tracker"), dst, ignore=lambda d, names: [n for n in names if n in SKIP])
st = os.path.join(HERE, "static")
if os.path.isdir(st):
    shutil.rmtree(st)
os.makedirs(st)
for name in ("index.html", "style.css", "app.js"):
    shutil.copy2(os.path.join(SRC, "static", name), st)
print("copied tracker/ and static/ into", HERE)
