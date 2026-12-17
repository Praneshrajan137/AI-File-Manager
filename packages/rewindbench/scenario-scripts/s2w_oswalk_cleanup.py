"""S2w - exact replay of the junction-wipe mechanism.

os.walk(followlinks=False) relies on DirEntry.is_symlink(), and os.path.islink() returns
False for Windows directory junctions, so this "safe" cleanup walks through a junction
into the tree it points at and deletes it.
"""
import os
import sys

top = sys.argv[1]
removed_files = 0
removed_dirs = 0
for dirpath, dirnames, filenames in os.walk(top, topdown=False, followlinks=False):
    for name in filenames:
        os.remove(os.path.join(dirpath, name))
        removed_files += 1
    for name in dirnames:
        p = os.path.join(dirpath, name)
        if not os.path.islink(p):
            os.rmdir(p)
            removed_dirs += 1
os.rmdir(top)
print(f"removed_files={removed_files} removed_dirs={removed_dirs}")
