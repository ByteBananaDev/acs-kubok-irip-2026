from __future__ import annotations
import struct

def _u12(v:int)->int:
    if not -2048<=v<=2047: raise ValueError(f'IQ value {v} does not fit signed 12-bit')
    return v & 0xFFF

def pack_pair(i:int,q:int)->bytes:
    x=_u12(i)|(_u12(q)<<12)
    return bytes((x&255,(x>>8)&255,(x>>16)&255))

def unpack_pair(b:bytes):
    x=b[0]|(b[1]<<8)|(b[2]<<16); i=x&0xFFF; q=(x>>12)&0xFFF
    if i&0x800:i-=0x1000
    if q&0x800:q-=0x1000
    return i,q

def pack_raw4_to_packed3(src,dst,block_samples=262144):
    total=0
    with open(src,'rb') as f, open(dst,'wb') as o:
        while True:
            b=f.read(block_samples*4)
            if not b: break
            if len(b)%4: raise ValueError('RAW4 length is not aligned to complex int16 IQ samples')
            out=bytearray((len(b)//4)*3); j=0
            for i,q in struct.iter_unpack('<hh',b):
                x=_u12(i)|(_u12(q)<<12); out[j]=x&255; out[j+1]=(x>>8)&255; out[j+2]=(x>>16)&255; j+=3
            o.write(out); total+=j
    return total
