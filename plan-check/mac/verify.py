"""Check ad hoc signature structure, hashes, and resources (not an Apple trust check)."""
import hashlib
import mmap
import plistlib
import struct
import sys
from pathlib import Path

root = Path(sys.argv[1]) / 'Contents'
meta = (root / 'Info.plist').read_bytes()
sealed = (root / '_CodeSignature' / 'CodeResources').read_bytes()
for name, details in plistlib.loads(sealed)['files2'].items():
    assert hashlib.sha256((root / name).read_bytes()).digest() == details['hash2']
exe = root / 'MacOS' / plistlib.loads(meta)['CFBundleExecutable']
with exe.open('rb') as f:
    data = mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ)
    assert struct.unpack_from('>II', data, 0) == (0xcafebabe, 2)
    for i, expected in enumerate([0x01000007, 0x0100000c]):
        cpu, _, offset, size, align = struct.unpack_from('>5I', data, 8+i*20)
        assert cpu == expected and offset % (2**align) == 0 and offset+size <= len(data)
        assert struct.unpack_from('<II', data, offset) == (0xfeedfacf, cpu)
        start = offset + 32
        sig = bundle = None
        for _ in range(struct.unpack_from('<I', data, offset+16)[0]):
            cmd, length = struct.unpack_from('<II', data, start)
            if cmd == 29:
                sig, sl = struct.unpack_from('<II', data, start+8)
            if cmd == 25 and data[start+8:start+13] == b'__BUN':
                bundle = True
            start += length
        assert bundle and sig and sl + sig <= size
        p = offset + sig
        magic, total, count = struct.unpack_from('>III', data, p)
        assert magic == 0xfade0cc0 and total <= sl
        slots = {}
        for j in range(count):
            num, loc = struct.unpack_from('>II',data,p+12+j*8)
            n = struct.unpack_from('>I',data,p+loc+4)[0]
            slots[num] = data[p+loc:p+loc+n]
        cd = slots[0]
        magic, length, version, flags, sh, ident, special, pages, limit, width, kind, _, shift = struct.unpack_from('>9I4B',cd)
        assert magic == 0xfade0c02 and flags & 2 and limit == sig
        assert width == 32 and kind == 2 and cd[ident:].split(b'\0',1)[0] == plistlib.loads(meta)['CFBundleIdentifier'].encode()
        if 5 in slots:
            assert plistlib.loads(slots[5][8:]) == {'com.apple.security.cs.allow-jit':True}
        slots.update({1:meta,3:sealed})
        assert special >= 3 and pages == (limit + (1<<shift)-1)>>shift
        for j in range(1,special+1):
            wanted = hashlib.sha256(slots[j]).digest() if j in slots else bytes(32)
            assert wanted == cd[sh-j*32:sh-j*32+32]
        for j in range(pages):
            page = data[offset+(j<<shift):offset+min(limit,(j+1)<<shift)]
            assert hashlib.sha256(page).digest() == cd[sh+j*32:sh+j*32+32]
        print(f'Verified {hex(cpu)} image, {pages} pages and {special} special slots.')
