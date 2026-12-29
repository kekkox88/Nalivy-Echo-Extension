/* Nalivy Core — external audio extension for Nalivy Modular Edition.
 * Based on Aura Eclipse · Nuvola (GPL-3.0), by kekkox88 and contributors.
 * YouTube Music / YouTube Video part: YouTube Music Download Helper, Copyright (C) 2026 y-exe,
 * SPDX-License-Identifier: GPL-3.0-only.
 *
 * Sources kept (only these):
 *   Qobuz    -> HQ (FLAC) + lossy (MP3)
 *   Tido     -> HQ (FLAC) + lossy (AAC)
 *   NetEase  -> HQ (FLAC) + lossy (AAC/MP3)
 *   JioSaavn -> lossy AAC/MP3
 *   YTM/YTV  -> lossy AAC and OPUS
 *
 * Source code of the full derivative: GPL-3.0. See LICENSE and README.md.
 */
var NC_DEV_WRITE = function (message) {
  try {
    var on = myspoti.settings.get('debugLogs');
    if (on === true || String(on) === 'true') myspoti.log('[Nalivy Core] ' + String(message).slice(0, 420));
  } catch (ignored) {}
};
// Always written to the log (no debugLogs setting needed): the [NC-LANES] tuning line.
var NC_LOG_ALWAYS = function (message) {
  try { myspoti.log(String(message).slice(0, 600)); } catch (ignored) {}
};
function txt(x) { return String(x == null ? '' : x); }
function norm(x) {
  var s = txt(x).toLowerCase();
  try { s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); } catch (ignored) {}
  return s.replace(/[^a-z0-9]+/g, ' ').trim();
}
var NC_JIOSAAVN = (function(){
  var B64_STD = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

  function base64ToBytes(b64) {
    var clean = String(b64 || '').replace(/[\r\n\s]/g, '').replace(/-/g, '+').replace(/_/g, '/');
    while (clean.length % 4 !== 0) clean += '=';
    var out = [];
    for (var i = 0; i < clean.length; i += 4) {
      var c0 = B64_STD.indexOf(clean.charAt(i));
      var c1 = B64_STD.indexOf(clean.charAt(i + 1));
      var c2 = clean.charAt(i + 2) === '=' ? -1 : B64_STD.indexOf(clean.charAt(i + 2));
      var c3 = clean.charAt(i + 3) === '=' ? -1 : B64_STD.indexOf(clean.charAt(i + 3));
      if (c0 < 0 || c1 < 0) break;
      var n = (c0 << 18) | (c1 << 12) | ((c2 < 0 ? 0 : c2) << 6) | (c3 < 0 ? 0 : c3);
      out.push((n >> 16) & 255);
      if (c2 >= 0) out.push((n >> 8) & 255);
      if (c3 >= 0) out.push(n & 255);
    }
    return out;
  }

  function bytesToBase64(bytes) {
    var out = '';
    for (var i = 0; i < bytes.length; i += 3) {
      var b0 = bytes[i] & 255;
      var has1 = i + 1 < bytes.length;
      var has2 = i + 2 < bytes.length;
      var b1 = has1 ? (bytes[i + 1] & 255) : 0;
      var b2 = has2 ? (bytes[i + 2] & 255) : 0;
      var n = (b0 << 16) | (b1 << 8) | b2;
      out += B64_STD.charAt((n >> 18) & 63);
      out += B64_STD.charAt((n >> 12) & 63);
      out += has1 ? B64_STD.charAt((n >> 6) & 63) : '=';
      out += has2 ? B64_STD.charAt(n & 63) : '=';
    }
    return out;
  }

  function hexToBytes(hex) {
    var s = String(hex || '').replace(/[^0-9a-fA-F]/g, '');
    var out = [];
    for (var i = 0; i + 1 < s.length; i += 2) {
      out.push(parseInt(s.substring(i, i + 2), 16) & 255);
    }
    return out;
  }

  function b64urlFromHex(hex) {
    return bytesToBase64(hexToBytes(hex))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  }

  function randomHex(byteCount) {
    var s = '';
    for (var i = 0; i < byteCount; i++) {
      var b = Math.floor(Math.random() * 256);
      s += (b < 16 ? '0' : '') + b.toString(16);
    }
    return s;
  }

  function bytesToUtf8(bytes) {
    var out = '';
    var i = 0;
    while (i < bytes.length) {
      var b0 = bytes[i++] & 255;
      if (b0 < 0x80) {
        out += String.fromCharCode(b0);
      } else if ((b0 & 0xe0) === 0xc0 && i < bytes.length) {
        var b1 = bytes[i++] & 255;
        out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
      } else if ((b0 & 0xf0) === 0xe0 && i + 1 < bytes.length) {
        var c1 = bytes[i++] & 255;
        var c2 = bytes[i++] & 255;
        out += String.fromCharCode(((b0 & 0x0f) << 12) | ((c1 & 0x3f) << 6) | (c2 & 0x3f));
      } else if ((b0 & 0xf8) === 0xf0 && i + 2 < bytes.length) {
        var d1 = bytes[i++] & 255;
        var d2 = bytes[i++] & 255;
        var d3 = bytes[i++] & 255;
        var cp = (((b0 & 0x07) << 18) | ((d1 & 0x3f) << 12) | ((d2 & 0x3f) << 6) | (d3 & 0x3f)) - 0x10000;
        out += String.fromCharCode(0xd800 + ((cp >> 10) & 0x3ff), 0xdc00 + (cp & 0x3ff));
      }
    }
    return out;
  }

  function pkcePair() {
    var verifier = b64urlFromHex(randomHex(32));
    var challenge = b64urlFromHex(myspoti.util.sha256(verifier));
    return { verifier: verifier, challenge: challenge };
  }

  // ── Pure-JS DES-ECB Decryptor for JioSaavn (`SaavnService.kt`, key "38346591")

  var DES_IP = [
    58,50,42,34,26,18,10,2, 60,52,44,36,28,20,12,4,
    62,54,46,38,30,22,14,6, 64,56,48,40,32,24,16,8,
    57,49,41,33,25,17,9,1,  59,51,43,35,27,19,11,3,
    61,53,45,37,29,21,13,5, 63,55,47,39,31,23,15,7
  ];
  var DES_FP = [
    40,8,48,16,56,24,64,32, 39,7,47,15,55,23,63,31,
    38,6,46,14,54,22,62,30, 37,5,45,13,53,21,61,29,
    36,4,44,12,52,20,60,28, 35,3,43,11,51,19,59,27,
    34,2,42,10,50,18,58,26, 33,1,41,9,49,17,57,25
  ];
  var DES_E = [
    32,1,2,3,4,5,     4,5,6,7,8,9,
    8,9,10,11,12,13,  12,13,14,15,16,17,
    16,17,18,19,20,21,20,21,22,23,24,25,
    24,25,26,27,28,29,28,29,30,31,32,1
  ];
  var DES_P = [
    16,7,20,21,29,12,28,17, 1,15,23,26,5,18,31,10,
    2,8,24,14,32,27,3,9,    19,13,30,6,22,11,4,25
  ];
  var DES_PC1 = [
    57,49,41,33,25,17,9,  1,58,50,42,34,26,18,
    10,2,59,51,43,35,27,  19,11,3,60,52,44,36,
    63,55,47,39,31,23,15, 7,62,54,46,38,30,22,
    14,6,61,53,45,37,29,  21,13,5,28,20,12,4
  ];
  var DES_PC2 = [
    14,17,11,24,1,5,   3,28,15,6,21,10,
    23,19,12,4,26,8,   16,7,27,20,13,2,
    41,52,31,37,47,55, 30,40,51,45,33,48,
    44,49,39,56,34,53, 46,42,50,36,29,32
  ];
  var DES_SHIFTS = [1,1,2,2,2,2,2,2,1,2,2,2,2,2,2,1];
  var DES_SBOX = [
    [14,4,13,1,2,15,11,8,3,10,6,12,5,9,0,7, 0,15,7,4,14,2,13,1,10,6,12,11,9,5,3,8, 4,1,14,8,13,6,2,11,15,12,9,7,3,10,5,0, 15,12,8,2,4,9,1,7,5,11,3,14,10,0,6,13],
    [15,1,8,14,6,11,3,4,9,7,2,13,12,0,5,10, 3,13,4,7,15,2,8,14,12,0,1,10,6,9,11,5, 0,14,7,11,10,4,13,1,5,8,12,6,9,3,2,15, 13,8,10,1,3,15,4,2,11,6,7,12,0,5,14,9],
    [10,0,9,14,6,3,15,5,1,13,12,7,11,4,2,8, 13,7,0,9,3,4,6,10,2,8,5,14,12,11,15,1, 13,6,4,9,8,15,3,0,11,1,2,12,5,10,14,7, 1,10,13,0,6,9,8,7,4,15,14,3,11,5,2,12],
    [7,13,14,3,0,6,9,10,1,2,8,5,11,12,4,15, 13,8,11,5,6,15,0,3,4,7,2,12,1,10,14,9, 10,6,9,0,12,11,7,13,15,1,3,14,5,2,8,4, 3,15,0,6,10,1,13,8,9,4,5,11,12,7,2,14],
    [2,12,4,1,7,10,11,6,8,5,3,15,13,0,14,9, 14,11,2,12,4,7,13,1,5,0,15,10,3,9,8,6, 4,2,1,11,10,13,7,8,15,9,12,5,6,3,0,14, 11,8,12,7,1,14,2,13,6,15,0,9,10,4,5,3],
    [12,1,10,15,9,2,6,8,0,13,3,4,14,7,5,11, 10,15,4,2,7,12,9,5,6,1,13,14,0,11,3,8, 9,14,15,5,2,8,12,3,7,0,4,10,1,13,11,6, 4,3,2,12,9,5,15,10,11,14,1,7,6,0,8,13],
    [4,11,2,14,15,0,8,13,3,12,9,7,5,10,6,1, 13,0,11,7,4,9,1,10,14,3,5,12,2,15,8,6, 1,4,11,13,12,3,7,14,10,15,6,8,0,5,9,2, 6,11,13,8,1,4,10,7,9,5,0,15,14,2,3,12],
    [13,2,8,4,6,15,11,1,10,9,3,14,5,0,12,7, 1,15,13,8,10,3,7,4,12,5,6,11,0,14,9,2, 7,11,4,1,9,12,14,2,0,6,10,13,15,3,5,8, 2,1,14,7,4,10,8,13,15,12,9,0,3,5,6,11]
  ];

  function desBytesToBits(bytes, offset, len) {
    var bits = [];
    for (var i = 0; i < len; i++) {
      var b = bytes[offset + i] & 255;
      for (var bit = 7; bit >= 0; bit--) bits.push((b >> bit) & 1);
    }
    return bits;
  }

  function desBitsToBytes(bits) {
    var out = [];
    for (var i = 0; i < bits.length; i += 8) {
      var b = 0;
      for (var j = 0; j < 8; j++) b = (b << 1) | (bits[i + j] & 1);
      out.push(b);
    }
    return out;
  }

  function desPermute(bits, table) {
    var out = new Array(table.length);
    for (var i = 0; i < table.length; i++) out[i] = bits[table[i] - 1];
    return out;
  }

  function desRotLeft28(arr, n) {
    return arr.slice(n).concat(arr.slice(0, n));
  }

  function desSubkeys(asciiKey8) {
    var keyBytes = [];
    for (var i = 0; i < 8; i++) keyBytes.push(asciiKey8.charCodeAt(i) & 255);
    var k56 = desPermute(desBytesToBits(keyBytes, 0, 8), DES_PC1);
    var c = k56.slice(0, 28);
    var d = k56.slice(28, 56);
    var subkeys = [];
    for (var r = 0; r < 16; r++) {
      c = desRotLeft28(c, DES_SHIFTS[r]);
      d = desRotLeft28(d, DES_SHIFTS[r]);
      subkeys.push(desPermute(c.concat(d), DES_PC2));
    }
    return subkeys;
  }

  var SAAVN_SUBKEYS = null;

  function desDecryptBlock(blockBits, subkeys) {
    var perm = desPermute(blockBits, DES_IP);
    var l = perm.slice(0, 32);
    var r = perm.slice(32, 64);
    for (var round = 15; round >= 0; round--) {
      var expR = desPermute(r, DES_E);
      var k = subkeys[round];
      var sOut = [];
      for (var s = 0; s < 8; s++) {
        var off = s * 6;
        var b0 = expR[off] ^ k[off];
        var b1 = expR[off + 1] ^ k[off + 1];
        var b2 = expR[off + 2] ^ k[off + 2];
        var b3 = expR[off + 3] ^ k[off + 3];
        var b4 = expR[off + 4] ^ k[off + 4];
        var b5 = expR[off + 5] ^ k[off + 5];
        var row = (b0 << 1) | b5;
        var col = (b1 << 3) | (b2 << 2) | (b3 << 1) | b4;
        var val = DES_SBOX[s][row * 16 + col];
        sOut.push((val >> 3) & 1, (val >> 2) & 1, (val >> 1) & 1, val & 1);
      }
      var f = desPermute(sOut, DES_P);
      var nextR = new Array(32);
      for (var x = 0; x < 32; x++) nextR[x] = l[x] ^ f[x];
      l = r;
      r = nextR;
    }
    return desPermute(r.concat(l), DES_FP);
  }

  function saavnDecryptUrl(encryptedBase64) {
    if (!encryptedBase64) return '';
    var cipher = base64ToBytes(encryptedBase64);
    if (!cipher.length || cipher.length % 8 !== 0) return '';
    if (!SAAVN_SUBKEYS) SAAVN_SUBKEYS = desSubkeys('38346591');
    var plainBytes = [];
    for (var off = 0; off < cipher.length; off += 8) {
      var blk = desDecryptBlock(desBytesToBits(cipher, off, 8), SAAVN_SUBKEYS);
      var dec = desBitsToBytes(blk);
      for (var j = 0; j < 8; j++) plainBytes.push(dec[j]);
    }
    var pad = plainBytes[plainBytes.length - 1];
    if (pad >= 1 && pad <= 8) {
      var validPad = true;
      for (var p = 1; p <= pad; p++) {
        if (plainBytes[plainBytes.length - p] !== pad) {
          validPad = false;
          break;
        }
      }
      if (validPad) plainBytes.length -= pad;
    }
    return bytesToUtf8(plainBytes).trim();
  }


var pauseUntil=0, recordingMatcher=null, recoveryMemory=null;
function txt(x){return String(x==null?'':x);}
function norm(x){return txt(x).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,' ').trim();}
function jioText(v){
 return txt(v).replace(/&amp;|&quot;|&apos;|&lt;|&gt;|&#(?:x[0-9a-f]+|[0-9]+);/gi,function(e){
  var known={'&amp;':'&','&quot;':'"','&apos;':"'",'&lt;':'<','&gt;':'>'},k=e.toLowerCase();
  if(Object.prototype.hasOwnProperty.call(known,k))return known[k];
  var n=k.indexOf('&#x')===0?parseInt(k.slice(3,-1),16):parseInt(k.slice(2,-1),10);
  return n>0&&n<=65535?String.fromCharCode(n):e;
 }).trim();
}
// B107 JIO catalogue compatibility: keep historical credits and parse structured roles.
function jioNames(v){
 if(v==null)return [];
 if(typeof v==='string')return jioText(v).split(/,\s*/).map(function(n){return n.trim();}).filter(Boolean);
 if(Array.isArray(v)){var all=[];v.slice(0,30).forEach(function(a){var names=typeof a==='string'?jioNames(a):a&&typeof a==='object'?jioNames(a.name||a.artistName||a.artist_name):[];names.forEach(function(n){if(all.indexOf(n)<0)all.push(n);});});return all;}
 if(typeof v==='object')return jioNames(v.name||v.artistName||v.artist_name);
 return [];
}
function jioPrimary(v){
 if(v&&typeof v==='object'&&!Array.isArray(v))return jioNames(v.primary||v.primary_artists||v.primaryArtists||v.singers||v.singer);
 return jioNames(v);
}
function artist(t){return jioNames(t.artist)[0]||jioNames(t.artists)[0]||'';}
function jioQueries(track){
 var title=jioText(track.title),lead=artist(track),primary=jioNames(track.artists)[0]||lead;
 var ordered=[lead+' '+title,title+' '+lead];
 if(primary&&norm(primary)!==norm(lead))ordered.push(primary+' '+title);
 ordered.push(title);
 var seen={};return ordered.map(function(q){return q.trim();}).filter(function(q){var k=q.toLowerCase();if(!k||seen[k])return false;seen[k]=true;return true;}).slice(0,4);
}
function jioDuration(mi,x){
 var s=mi.duration||x.duration, n=Number(s);
 if(typeof s==='string'&&/^\d{1,3}:[0-5]\d$/.test(s)){var p=s.split(':');n=Number(p[0])*60+Number(p[1]);}
 if(!(n>0&&n<=86400))n=Number(mi.durationMs||x.durationMs||mi.duration_ms||x.duration_ms)/1000;
 return isFinite(n)&&n>0&&n<=86400?n:0;
}
function jioCatalogueCandidate(x,track,admission){
 function reject(reason){if(admission)admission[reason]=(admission[reason]||0)+1;return null;}
 if(!x||typeof x!=='object'||Array.isArray(x))return reject('invalid-row');
 var id=x.id||x.songId||x.song_id;
 if((typeof id!=='string'&&typeof id!=='number')||!String(id).trim())return reject('missing-id');
 if(x.type&&String(x.type).toLowerCase()!=='song'&&String(x.type).toLowerCase()!=='track')return reject('not-song');
 var mi=x.more_info||x.moreInfo||{};
 function denied(v){return v===false||v===0||/^(false|0)$/i.test(String(v));}
 function yes(v){return v===true||v===1||/^(true|1)$/i.test(String(v));}
 // Catalogue rights metadata is not a recording identity field. Explicit streaming denial remains enforced.
 if(denied(x.streamable)||denied(mi.streamable)||denied(x.allowStreaming)||denied(mi.allowStreaming))return reject('stream-denied');
 if(yes(x.preview)||yes(mi.preview)||yes(x.drm)||yes(mi.drm))return reject('preview-or-drm');
 var map=mi.artistMap||x.artistMap||{},names=jioNames(map.primary_artists);
 if(!names.length)names=jioNames(map.primaryArtists||map.primary);
 if(!names.length)names=jioNames(mi.primary_artists)||[];
 if(!names.length)names=jioNames(x.primary_artists);
 if(!names.length)names=jioNames(x.primaryArtists||mi.primaryArtists);
 if(!names.length)names=jioPrimary(x.artists);
 if(!names.length)names=jioPrimary(mi.artists);
 if(!names.length)names=jioNames(x.artist||mi.artist);
 if(!names.length)names=jioNames(mi.singers||x.singers);
 // Restore b105 catalogue evidence, not its old substring admission. Music
 // and subtitle may name a composer or album: accept only a complete exact
 // requested lead credit, and only when structured performer data is absent.
 if(!names.length&&track){
  var lead=norm(artist(track));
  var legacy=[mi.music,x.subtitle];
  for(var j=0;j<legacy.length&&!names.length;j++){
   var credit=jioNames(legacy[j]);
   if(lead&&credit.length===1&&norm(credit[0])===lead)names=credit;
  }
 }
 var seconds=jioDuration(mi,x);
 return {id:id,title:jioText(x.title||x.song||x.name),artists:names,duration:seconds,
 isrc:mi.isrc||x.isrc,version:jioText(mi.version||x.version),title_version:jioText(mi.title_version||x.title_version),streamable:x.streamable};
}
function jioTrace(stage,result,status){
 try{myspoti.log('[JIO] stage='+stage+' result='+result+(status===undefined?'':' http='+status));}catch(ignored){}
}
function jioRows(data){
 if(!data||typeof data!=='object'||data.success===false||data.ok===false||data.error)return null;
 if(Array.isArray(data.results))return data.results;
 if(data.data&&Array.isArray(data.data.results))return data.data.results;
 if(data.songs&&Array.isArray(data.songs.results))return data.songs.results;
 if(data.songs&&Array.isArray(data.songs.data))return data.songs.data;
 if(data.data&&Array.isArray(data.data.songs))return data.data.songs;
 if(data.data&&data.data.songs&&Array.isArray(data.data.songs.results))return data.data.songs.results;
 return null;
}
var jioRejectReason=null;
function jget(url,ms,headers,out){
 try{
  var r=myspoti.http.request({url:url,method:'GET',headers:headers||{},timeout:ms});
  out.status=Number(r&&r.status)||0;
  if(out.status===429||out.status===503){
   var headersOut=r.headers||{},retry='';
   Object.keys(headersOut).forEach(function(k){if(k.toLowerCase()==='retry-after')retry=String(headersOut[k]);});
   var wait=/^\d+(?:\.\d+)?$/.test(retry)?Number(retry)*1000:Date.parse(retry)-Date.now();
   pauseUntil=Math.max(pauseUntil,Date.now()+Math.max(30000,isFinite(wait)?wait:0));
  }
  if(!r||r.error||r.ok===false||out.status>=400)return null;
  var body=r.body;
  return typeof body==='string'?JSON.parse(body):(body&&typeof body==='object'?body:null);
 }catch(e){return null;}
}
// B107: bounded profile-scoped Jio stream refusal record, no URLs or response bodies.
function jioHealthOwner(){try{return String(myspoti.settings.get('b63Profile')||'default');}catch(ignored){return 'default';}}
function jioHealthRead(){
 var owner=jioHealthOwner(),now=Date.now(),row=null;
 try{row=myspoti.storage.get('jio_stream_health_v1');}catch(ignored){}
 return row&&row.owner===owner&&Number(row.at)<=now&&now-Number(row.at)<=120000?row:{owner:owner,at:now,count:0,until:0};
}
function jioNoteMedia(status){
 var row=jioHealthRead(),now=Date.now();
 if(status===200||status===206){row.count=0;row.until=0;}
 else if(status===403){
  if(Number(row.until)>now)return;
  row.count=now-Number(row.at)<=30000?Math.min(2,(Number(row.count)||0)+1):1;
  if(row.count>=2){row.until=now+60000;try{myspoti.log('[JIO] stage=admission result=stream-cooldown cooldown_ms=60000');}catch(ignored){}}
 }else return;
 row.at=now;try{myspoti.storage.set('jio_stream_health_v1',row);}catch(ignored){}
}
function jioStreamHeld(){var row=jioHealthRead(),now=Date.now();return Number(row.until)>now&&Number(row.until)<=now+60000;}
function jioDeclaredFormat(contentType,body,bytes){
 var ct=String(contentType||'').toLowerCase().trim(),mime=ct.split(';')[0].trim();
 if(/^(text\/|application\/(?:json|xml|problem\+json))/.test(mime)||mime==='audio/opus'||/codecs\s*=\s*["']?opus/.test(ct))return 'unknown';
 var declared=/^audio\/(?:mpeg|mp3|x-mp3|mpeg3|x-mpeg3|x-mpeg|mpga)$/.test(mime)?'mp3':
   /^audio\/(?:aac|aacp|x-aac)$/.test(mime)||/codecs\s*=\s*["']?mp4a\.40\./.test(ct)?'aac':
   /^(audio\/(?:mp4|m4a|x-m4a)|application\/mp4)$/.test(mime)?'mp4-container':'unknown';
 // ID3 is not exclusive to MP3. Validate Layer III or ADTS when bytes are available.
 var sig='unknown',off=0;
 if(bytes&&bytes.length>=10&&bytes[0]===73&&bytes[1]===68&&bytes[2]===51&&
    bytes[6]<128&&bytes[7]<128&&bytes[8]<128&&bytes[9]<128)
   off=10+(bytes[6]<<21)+(bytes[7]<<14)+(bytes[8]<<7)+bytes[9];
 if(bytes&&bytes.length>=off+4&&bytes[off]===255){
   var h=bytes[off+1],n=bytes[off+2],rate=(n>>4)&15;
   if((h&224)===224&&((h>>3)&3)!==1&&((h>>1)&3)===1&&rate>0&&rate<15&&((n>>2)&3)!==3)sig='mp3';
   else if((h&246)===240&&((n>>2)&15)<13)sig='aac';
 }
 if(String(body||'').substring(4,8)==='ftyp'||(bytes&&bytes.length>=8&&bytes[4]===102&&bytes[5]===116&&bytes[6]===121&&bytes[7]===112))sig='mp4-container';
 if(sig!=='unknown'&&declared!=='unknown'&&sig!==declared&&!(sig==='mp4-container'&&declared==='aac'))return 'unknown';
 if(sig!=='unknown')return sig;
 // Explicit service MIME is a declaration, not a measured bitrate or playback proof.
 return declared;
}
function jioContentType(r){
 var ct='';if(r&&r.headers)for(var h in r.headers)if(h.toLowerCase()==='content-type')ct=String(r.headers[h]||'').toLowerCase();
 return ct;
}
function jioProbeMedia(url,deadline){
 var headers={Range:'bytes=0-41',Accept:'audio/*,*/*'},timeout=Math.min(2100,deadline-Date.now()-250);
 // Build618 historical HTTP transport, using only the catalogue-issued address.
 var r=myspoti.http.request({url:url,method:'GET',timeout:timeout,headers:headers});
 var status=Number(r&&r.status||0),ct=jioContentType(r),body=r&&typeof r.body==='string'?r.body:'',bytes=null;
 var format=jioDeclaredFormat(ct,body,null);
 // Only inspect bytes of a successful partial response. Never retry a refusal
 // via another transport, altered URL or quality rendition.
 if(r&&!r.error&&status===206&&format==='unknown'&&!/^(text\/|application\/(?:json|xml))/.test(ct)&&
    myspoti.http&&typeof myspoti.http.get==='function'&&deadline-Date.now()>1000){
   var br=myspoti.http.get(url,{base64Range:true,headers:headers,timeout:Math.min(1200,deadline-Date.now()-250)});
   var bs=Number(br&&br.status||0);
   if(bs===401||bs===403||bs===451||bs===429)return {response:br,status:bs,contentType:jioContentType(br),format:'unknown'};
   if(br&&!br.error&&bs===206){
      var raw=typeof br.body==='string'?br.body:'';
      if(raw.length<=128&&/^[A-Za-z0-9+/]+={0,2}$/.test(raw))try{bytes=base64ToBytes(raw);}catch(ignored){}
      format=jioDeclaredFormat(jioContentType(br)||ct,'',bytes);
   }
 }
 return {response:r,status:status,contentType:ct,format:format};
}
function resolve(track,deadline,smartSaver,diagnostics){
 if(Date.now()<pauseUntil||jioStreamHeld()){if(diagnostics)diagnostics.reason='JIO_SOURCE_COOLDOWN';jioTrace('admission','server-cooldown');return null;}
 if(deadline-Date.now()<2000){jioTrace('admission','budget');return null;}
 var title=jioText(track.title),lead=artist(track);
 if(!title||!lead){jioTrace('admission','missing-metadata');return null;}
 if(!recordingMatcher){jioTrace('admission','matcher-unavailable');return null;}
 var queries=jioQueries(track),best=null,score=-1,nearest=[];
 var rememberedId=recoveryMemory?recoveryMemory.lookup(track):'';
 var seenRows=0,validRows=0,identityMiss=0,unavailable=0,reasons={},admission={};
 for(var qi=0;qi<queries.length&&!best;qi++){
  if(deadline-Date.now()<2000||Date.now()<pauseUntil)break;
  // Query expansion changes discovery only, never recording admission.
  // Preserve the audio reserve and avoid speculative extra requests.
  if(qi>=2&&track.ahead===true)break;
  var api='https://www.jiosaavn.com/api.php?__call=search.getResults&_format=json&_marker=0&api_version=4&ctx=web6dot0&p=1&n=10&q='+encodeURIComponent(queries[qi]);
  var searchOutcome={};jioTrace('catalog','attempt');
  try{myspoti.log('[JIO-QUERY] index='+(qi+1)+' kind='+(queries[qi]===title?'title-only':'title-artist')+' remaining_ms='+Math.max(0,deadline-Date.now()));}catch(ignored){}
  // B79 compatibility: catalogue request headers only; never propagate to media or other providers.
  var data=jget(api,Math.min(qi?1800:2300,deadline-Date.now()-1300),{'X-Forwarded-For':'49.36.0.1','X-Real-IP':'49.36.0.1','Accept-Language':'en-IN,en;q=0.9'},searchOutcome);
  var rows=jioRows(data);
  if(!rows){jioTrace('catalog',Date.now()<pauseUntil?'server-cooldown':'inconclusive',searchOutcome.status||0);continue;}
  jioTrace('catalog',rows.length?'response':'empty',searchOutcome.status||0);
  for(var i=0;i<Math.min(rows.length,10);i++){
   seenRows++;
   var x=rows[i],candidate=jioCatalogueCandidate(x,track,admission);if(!candidate)continue;
   validRows++;
   var m=recordingMatcher(track,candidate,'jio');
   if(!m){identityMiss++;var reason=jioRejectReason?jioRejectReason(track,candidate,'jio'):'identity';reasons[reason]=(reasons[reason]||0)+1;
    if(nearest.length<6)nearest.push({title:candidate.title,artists:candidate.artists.slice(0,4),duration:candidate.duration,version:candidate.version,reason:reason});
    continue;}
   var mi=x.more_info||x.moreInfo||{},enc=mi.encrypted_media_url||x.encrypted_media_url;if(!enc){unavailable++;continue;}
   if(m&&(m.score>score||(m.score===score&&String(m.id)===rememberedId))){
    score=m.score;best={enc:enc,high:String(mi['320kbps']).toLowerCase()==='true',match:m};
   }
  }
 }
 if(!best){
  jioTrace('match',unavailable?'matched-no-stream':seenRows?'no-safe-match':'empty-or-inconclusive');
  try{myspoti.log('[JIO-MATCH] rows='+seenRows+' eligible='+validRows+' identity_rejected='+identityMiss+' matched_no_stream='+unavailable+' admission='+JSON.stringify(admission)+' reasons='+JSON.stringify(reasons));}catch(ignored){}
  try{myspoti.log('[JIO-MATCH-DETAIL] requested='+JSON.stringify({title:title,artist:lead})+' candidates='+JSON.stringify(nearest));}catch(ignored){}
  if(diagnostics)diagnostics.reason=unavailable?'JIO_MATCH_NO_STREAM':seenRows?'JIO_IDENTITY_REJECTED':'JIO_CATALOG_EMPTY';
  return null;
 } NC_DEV_WRITE('[WHALE268] JioSaavn MATCH: accettato; variante320_dichiarata='+ (best.high?'si':'no'));
 var url=saavnDecryptUrl(best.enc);if(!/^https?:\/\//i.test(url)){NC_DEV_WRITE('[WHALE268] JioSaavn URL: decodifica non valida');return null;}url=url.replace(/^http:/i,'https:');
 // The catalogue-provided media address is the only candidate.
 // Do not synthesize a different rendition: signatures/entitlements can be URL-specific.
 var variants=[{url:url,kbps:0}];
 jioTrace('stream','original-address');
 jioTrace('stream','legacy-request');
 for(var k=0;k<variants.length;k++){
  if(deadline-Date.now()<1100){jioTrace('stream','budget');break;}
  var v=variants[k];
  // Another worker may have established a profile hold during catalogue lookup.
  if(jioStreamHeld()){if(diagnostics)diagnostics.reason='JIO_SOURCE_COOLDOWN';jioTrace('admission','server-cooldown');return null;}
  try{
   var probe=jioProbeMedia(v.url,deadline),r=probe.response,status=probe.status,ct=probe.contentType;
   if(status===401||status===403||status===451||status===429){
    jioNoteMedia(status);
    if(diagnostics)diagnostics.reason=status===429?'JIO_RATE_LIMIT':'JIO_ACCESS_DENIED';
    jioTrace('stream',status===429?'rate-limited':'access-denied',status);return null;
   }
   if(r&&!r.error&&(status===200||status===206)&&ct.indexOf('text/html')<0&&ct.indexOf('application/json')<0&&ct.indexOf('text/plain')<0){
    {
     NC_DEV_WRITE('[WHALE268] JioSaavn URL: HTTP='+status+' tipo='+(ct||'ND')+' variante_richiesta='+(v.kbps||'originale')+'kbps; bitrate_effettivo=NON_VERIFICATO');
     var declaredFormat=probe.format;
     if(declaredFormat==='unknown'){
       try{myspoti.log('[JIO-CODEC] result=unconfirmed');}catch(ignored){}
       continue;
     }
     jioNoteMedia(status);
     try{myspoti.log('[JIO-CODEC] result=admitted format='+declaredFormat);}catch(ignored){}
     if(recoveryMemory)recoveryMemory.save(track,best.match);
     return {url:v.url,provider:'JioSaavn',format:declaredFormat,kbps:v.kbps||0,
       requestedKbps:v.kbps||0,bitrateVerified:false,durationMs:best.match.duration,isrcMatched:best.match.matched===true};
    }
   }
   NC_DEV_WRITE('[WHALE268] JioSaavn URL: variante='+v.kbps+' HTTP='+status+' tipo='+(ct||'ND')+' errore='+(r&&r.error?String(r.error).slice(0,90):'nessuno')+' non valida');
  }catch(e){NC_DEV_WRITE('[WHALE268] JioSaavn URL: variante='+v.kbps+' eccezione='+String(e).slice(0,110));}
 }
jioTrace('stream','no-validated-variant');return null;
}
return {resolve:resolve,admissionReason:function(){return Date.now()<pauseUntil||jioStreamHeld()?'jio-source-cooldown':'';},reset:function(){pauseUntil=0;},configureRecording:function(matcher,reject){recordingMatcher=matcher;jioRejectReason=reject||null;},setRecoveryMemory:function(m){recoveryMemory=m;}};
})();
/* ── NetEase · HQ + lossy (Aura NETEASE_FAST) ──────────────────────────────────────── */
var NETEASE_FAST = (function () {
  var SEARCH = 'https://music.163.com/api/cloudsearch/pc';
  var STREAM = 'https://music-api.gdstudio.xyz/api.php';
  var matchCache = {}, cacheKeys = [];
  var recordingMatcher=null, queryAlias=null;
  // Kaizen: short negative URL cooldown for repeated requests to the same NetEase ID.
  // No successful audio URL is cached here (URLs may expire).
  var urlMisses = {}, URL_MISS_MS = 20000;
  var TTL = 20 * 60 * 1000, MATCH_MISS_MS=30000;
  function matchMissTtl(track){return queryAlias&&queryAlias(track)?5000:MATCH_MISS_MS;}
  // Only completed nonempty catalogues are eligible for short negative reuse.
  function clearMatchCache() { matchCache = {}; cacheKeys = []; urlMisses = {}; try{myspoti.storage.set('netease_match_miss_v3',{});myspoti.storage.set('netease_catalog_hits_v1',{});myspoti.storage.set('netease_url_absence_v1',{});myspoti.storage.set('netease_route_hold_v1',{});}catch(ignored){} }
  // Catalogue evidence is profile/recording scoped; URL absence also uses bitrate.
  // Never persist stream URLs, errors, tokens or unvalidated catalogue rows.
  var SHARED_EVIDENCE_MS=120000, SHARED_EVIDENCE_MAX=24;
  // B107 NETEASE transient recovery: server-directed backoff and short 503 hold.
  function evidenceTtl(store){return store==='netease_catalog_hits_v1'||store==='netease_route_hold_v1'?7*86400000:store==='netease_url_absence_v1'?20000:SHARED_EVIDENCE_MS;}
  function evidenceHash(key){try{return String(myspoti.util.sha256(key)||'');}catch(ignored){return '';}}
  function sharedEvidence(store,hash,now){
    if(!hash)return null;
    try{var map=myspoti.storage.get(store)||{},row=map[hash];return row&&Number(row.until)>now&&Number(row.until)<=now+evidenceTtl(store)?row:null;}catch(ignored){return null;}
  }
  function saveEvidence(store,hash,row,ttl){
    if(!hash)return;
    try{var now=Date.now(),map=myspoti.storage.get(store)||{};Object.keys(map).forEach(function(k){if(!map[k]||Number(map[k].until)<=now||Number(map[k].until)>now+evidenceTtl(store))delete map[k];});
      row.until=now+(ttl==null?evidenceTtl(store):ttl);map[hash]=row;var keys=Object.keys(map).sort(function(a,b){return Number(map[a].until)-Number(map[b].until);});while(keys.length>SHARED_EVIDENCE_MAX)delete map[keys.shift()];
      if(store==='netease_catalog_hits_v1')while(keys.length&&JSON.stringify(map).length>16384)delete map[keys.shift()];
      myspoti.storage.set(store,map);
    }catch(ignored){}
  }
  function cacheableMatches(rows){return Array.isArray(rows)&&rows.length>0&&rows.length<=2&&rows.every(function(r){return r&&/^\d{1,24}$/.test(String(r.id))&&Number(r.duration)>0&&Number(r.duration)<=86400000&&typeof r.matched==='boolean';});}
  function norm(v) { return String(v || '').toLowerCase().replace(/\([^)]*\)|\[[^]]*\]/g, ' ').replace(/[^a-z0-9\u00c0-\u024f]+/g, ' ').replace(/\s+/g, ' ').trim(); }
  function neteaseRetryAfter(r){
    var h=r&&r.headers||{},v=null;Object.keys(h).some(function(k){if(k.toLowerCase()!=='retry-after')return false;v=String(h[k]);return true;});
    if(v===null||!v.trim())return null;
    var ms=/^\d+$/.test(v.trim())?Number(v)*1000:typeof Date.parse==='function'?Date.parse(v)-Date.now():NaN;
    return isFinite(ms)?Math.max(0,Math.min(7*86400000,ms)):null;
  }
  function holdNetEaseRoute(outcome){
    var ms=Math.max(outcome.status===429?SHARED_EVIDENCE_MS:(outcome.status>=500?180000:15000),Number(outcome.retryAfterMs)||0);
    saveEvidence('netease_route_hold_v1',routeHash(),{kind:'transport',status:outcome.status},ms);
    if(outcome.status>=500){try{myspoti.storage.set('nc_gd_hold_v1',Date.now()+ms);}catch(ignored){}}
    try{myspoti.log('[NUVOLA-BREAKER] lane=netease-stream state=open cause=http-'+outcome.status+' cooldown_ms='+ms);}catch(ignored){}
  }
  function request(url, ms, outcome) {
    try {
      var r = myspoti.http.request({url:url,method:'GET',headers:{'Accept':'application/json'},timeout:ms});
      if(outcome){outcome.status=Number(r&&(r.status||r.statusCode))||0;outcome.kind=outcome.status>=400?'http':!r||r.error||r.ok===false?'transport':'response';outcome.retryAfterMs=neteaseRetryAfter(r);if(typeof SOURCE_MANAGER!=='undefined'&&SOURCE_MANAGER.diagnostic&&outcome.kind!=='response')outcome.diagnostic=SOURCE_MANAGER.diagnostic(outcome.status>=400?'HTTP_'+outcome.status:String(r&&r.error||''));}
      if (!r || r.error || r.ok === false || Number(r.status || r.statusCode || 0) >= 400) return null;
      var v = r.body;
      if(typeof v==='string'){
        try{v=JSON.parse(v);}catch(invalid){if(outcome)outcome.kind='invalid-json';return null;}
      }
      if(!v||typeof v!=='object'){if(outcome)outcome.kind='invalid-response';return null;}
      return v;
    } catch(e) { if(outcome){outcome.kind=/\b(?:InterruptedException|CancellationException)\b/.test(String(e))?'cancelled':'transport';if(typeof SOURCE_MANAGER!=='undefined'&&SOURCE_MANAGER.diagnostic)outcome.diagnostic=outcome.kind==='cancelled'?'CANCELLED':SOURCE_MANAGER.diagnostic(String(e));}return null; }
  }
  function artistOf(track) {
    if (track.artist) return typeof track.artist === 'string' ? track.artist : (track.artist.name || '');
    var aa = track.artists || [];
    return aa.length ? (typeof aa[0] === 'string' ? aa[0] : (aa[0] && aa[0].name) || '') : '';
  }
  function scopeOwner(){try{return String(myspoti.settings.get('b63Profile')||'default');}catch(ignored){return 'default';}}
  function recordingKey(track,forDownload){return JSON.stringify(['historical-discovery-v1/catalog-v6',scopeOwner(),!!forDownload,String(track.title),artistOf(track),track.artists||[],Number(track.durationMs||(track.duration&&track.duration*1000)||0),String(track.isrc||''),String(track.version||''),String(track.title_version||'')]);}
  function routeHash(){return evidenceHash('netease-stream-route-v1|'+scopeOwner());}
  // B107 root-local transport exhaustion. Not a catalogue miss or provider cooldown.
  function rootTransportKey(track){
    var end=Number(track&&track._nuvolaRootDeadline),now=Date.now();
    if(!track||track._nalivySoloSource||track._nalivyRefresh===true||track.ahead===true||track._nalivyLowCost===true||track._nalivyPlaybackFirst!==true||!(end>now&&end<=now+60000))return '';
    return evidenceHash(JSON.stringify(['netease-root-transport-v1',recordingKey(track,false),end]));
  }
  // Key of a root transport failure this call: shared by the HQ lane and the lossy lane
  // so a dead GD Studio route is not asked again (any cap, not only wide ones).
  function transportKey(track,forDownload){
    if(!track||forDownload||track.ahead===true||track._nalivyLowCost===true||track._nalivyRefresh===true)return '';
    var k=rootTransportKey(track);
    return k||evidenceHash('netease-transport-v1|'+recordingKey(track,false));
  }
  function hasValidatedMatch(track,compressedOnly,smartSaver){
    if(!track||!track.title||!artistOf(track)||track._nalivyRefresh===true)return false;
    var now=Date.now(),key=recordingKey(track,false),local=matchCache[key];
    if(local&&now-local.at>=0&&now-local.at<TTL&&cacheableMatches(local.matches))return true;
    var hit=sharedEvidence('netease_catalog_hits_v1',evidenceHash(key),now);
    return !!(hit&&cacheableMatches(hit.matches));
  }
  function admissionReason(track,compressedOnly){
    if(!track||!track.title||!artistOf(track)||track._nalivyRefresh===true)return '';
    var now=Date.now();
    var tk=transportKey(track,false);
    if(tk&&sharedEvidence('netease_root_transport_v1',tk,now))return 'root-hq-transport-exhausted';
    if(sharedEvidence('netease_route_hold_v1',routeHash(),now))return !compressedOnly&&neteaseDirectAllowed(track)?'':'transport-hold';
    var key=recordingKey(track,false),hash=evidenceHash(key),br=compressedOnly?320:999;
    if(!hash)return '';
    var hit=sharedEvidence('netease_catalog_hits_v1',hash,now);
    if(hit&&cacheableMatches(hit.matches))return hit.matches.every(function(r){return !!sharedEvidence('netease_url_absence_v1',evidenceHash('url|'+key+'|'+String(r.id)+'|'+br),now);})&&!( !compressedOnly&&neteaseDirectAllowed(track))?'confirmed-url-absence':'';
    try{var misses=myspoti.storage.get('netease_match_miss_v3')||{},until=Number(misses[evidenceHash(key+'|'+br)]);if(until>now&&until<=now+matchMissTtl(track))return 'confirmed-catalog-miss';}catch(ignored){}
    return '';
  }
  // Adaptive discovery is metadata-only. A catalogue result is never a stream.
  function discoveryPlan(track, provider){
    var original=String(track&&track.title||''),artist=artistOf(track||{});
    var alias=queryAlias?queryAlias(track):'',clean=alias||original;
    var known=/^(?:baisha\s*jaws|bai\s*sha\s*jaws|白[鯊鲨]\s*jaws)$/i.test(artist);
    var nativeCredit=known?'白鲨JAWS':artist;
    var localCredit=known&&provider==='netease'&&/^白鲨\s*jaws$/i.test(artist)&&alias&&alias!==original?'BaishaJAWS':nativeCredit;
    return {original:original+' '+artist,localized:clean+' '+localCredit,mirror:clean+' '+nativeCredit,knownAlias:known};
  }
  // GD Studio documents sizes in KB and 740/999 as quality selectors,
  // not measured FLAC bitrates. Share the existing transport; never infer
  // entitlement from a catalogue hit or a quality label.
  function gdStudioRequest(provider,kind,value,br,cap,outcome,send){
    if(provider!=='netease')return null;
    if(kind!=='search'&&kind!=='url')return null;
    if(!(Number(cap)>=300))return null;
    var url=STREAM+'?types='+kind+'&source='+provider;
    if(kind==='search')url+='&name='+encodeURIComponent(String(value).slice(0,240))+'&count=8&pages=1';
    else url+='&id='+encodeURIComponent(String(value))+'&br='+br;
    var o=outcome||{},d=(send||request)(url,cap,o);
    if((o.status===429||o.status===503)&&kind==='search')holdNetEaseRoute(o);
    if(d&&(d.error||d.ok===false||d.success===false||
       (d.code!=null&&Number(d.code)!==0&&Number(d.code)!==200)||
       (kind==='url'&&Array.isArray(d)))){
      o.kind='application-error';return null;
    }
    return d;
  }
  // Format declarations are not byte verification. Resolve only known audio
  // aliases and never promote an MP4 container alone over an explicit codec.
  function neteaseCodecEvidence(d,url){
    function label(v){
      v=String(v||'').toLowerCase().trim().split(';')[0].trim();
      if(/^(?:flac|audio\/(?:x-)?flac)$/.test(v))return 'flac';
      if(/^(?:mp3|audio\/mpeg|audio\/mp3|audio\/x-mp3)$/.test(v))return 'mp3';
      if(/^(?:aac|m4a|audio\/(?:x-)?aac|audio\/(?:x-)?m4a|mp4a\.40\.(?:2|5|29))$/.test(v))return 'aac';
      if(/^(?:mp4|audio\/mp4)$/.test(v))return 'mp4';
      if(/^(?:opus|ogg|vorbis|wav|alac|audio\/ogg|audio\/opus|audio\/wav)$/.test(v))return 'other';
      return '';
    }
    var declared=[],ext=/\.(flac|mp3|aac|m4a|mp4)(?:[?#]|$)/i.exec(url);
    [d.codec,d.codecs,d.format,d.type,d.mimeType,d.mime_type,d.contentType].forEach(function(v){
      var k=label(v);if(k&&declared.indexOf(k)<0)declared.push(k);
    });
    var suffix=ext?label(ext[1]):'';
    var evidence=declared.slice();
    if(suffix&&evidence.indexOf(suffix)<0)evidence.push(suffix);
    var codecs=evidence.filter(function(k){return k!=='mp4';});
    // MP4/M4A can carry several codecs. The legacy AAC-container convention
    // is accepted only with no contradictory known codec.
    if(codecs.length>1||(codecs.length===1&&codecs[0]!=='aac'&&evidence.indexOf('mp4')>=0))
      return {codec:'conflict',source:'conflicting-declarations'};
    return {codec:codecs[0]||(evidence.indexOf('mp4')>=0?'aac':'unknown'),
      source:declared.length?'API declaration':suffix?'URL extension':'none'};
  }
  function gdAudioMetrics(d,targetMs,compressedOnly){
    var br=Number(d.br||0),size=Number(d.size||0),kbps=Number(d.kbps||0);
    if(kbps>10000)kbps=Math.round(kbps/1000);
    if(!(isFinite(kbps)&&kbps>0))kbps=0;
    // 128/192/320 are nominal lossy rates; 740/999 are not bitrate evidence.
    var nominal=compressedOnly&&(br===128||br===192||br===320)?br:0;
    var estimate=kbps||nominal;
    var preview=d.preview===true||d.sample===true||!!d.freeTrialInfo||d.encrypted===true||!!d.drm;
    if(!preview&&isFinite(size)&&size>0&&estimate&&targetMs>65000)
      preview=size*8/estimate<48; // KB -> kilobits, divided by kb/s.
    return {kbps:estimate,preview:preview};
  }
  function neteaseMediaHost(url){return /^https:\/\/(?:[a-z0-9-]+\.)*music\.126\.net(?::443)?\//i.test(String(url||''));}
  var B64CHARS='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  function neteaseB64Bytes(b64){
    var s=String(b64||'').replace(/[^A-Za-z0-9+/=]/g,''),out=[];
    for(var i=0;i+3<s.length;i+=4){
      var a=B64CHARS.indexOf(s.charAt(i)),b=B64CHARS.indexOf(s.charAt(i+1)),c=s.charAt(i+2)==='='?-1:B64CHARS.indexOf(s.charAt(i+2)),e=s.charAt(i+3)==='='?-1:B64CHARS.indexOf(s.charAt(i+3));
      if(a<0||b<0)break;
      var n=(a<<18)|(b<<12)|((c<0?0:c)<<6)|(e<0?0:e);
      out.push((n>>16)&255);if(c>=0)out.push((n>>8)&255);if(e>=0)out.push(n&255);
    }
    return out;
  }
  // Length in seconds of a FLAC stream from its first 64 bytes (STREAMINFO total samples).
  // Returns 0 when it cannot be read; a 0 never rejects a candidate.
  function neteaseFlacSeconds(url,deadline){
    if(!neteaseMediaHost(url)||!myspoti.http||typeof myspoti.http.get!=='function'||deadline-Date.now()<900)return 0;
    try{
      var r=myspoti.http.get(url,{base64Range:true,headers:{Range:'bytes=0-63',Accept:'audio/flac'},timeout:Math.min(700,deadline-Date.now()-300)});
      if(!r||r.error||Number(r.status)!==206)return 0;
      var b=neteaseB64Bytes(r.body);
      if(b.length<34||b[0]!==0x66||b[1]!==0x4c||b[2]!==0x61||b[3]!==0x43)return 0;
      var sampleRate=(b[18]<<12)|(b[19]<<4)|(b[20]>>4);
      var samples=(b[21]&0x0f)*4294967296+b[22]*16777216+b[23]*65536+b[24]*256+b[25];
      if(!sampleRate||sampleRate>1048575||!(samples>0))return 0;
      return samples/sampleRate;
    }catch(ignored){return 0;}
  }
  // Anonymous standard NetEase path, only with explicit rights evidence.
  // Do not use unblock, alternate IP, shared account credentials, or preview.
  function neteaseDirectAllowed(track){
    // Foreground playback is the default: do not require the host flag, only exclude
    // ahead (speculative) and low-cost (Colibri) calls, so the direct FLAC path can
    // run when the standard URL is codec-rejected (mp3 extension) or expired.
    return !!(track&&track.ahead!==true&&track._nalivyLowCost!==true&&
      myspoti.http&&typeof myspoti.http.get==='function'&&!sharedEvidence('netease_direct_hold_v1',routeHash(),Date.now()));
  }
  function neteaseDirectFlac(track,match,deadline,boundedRequest){
    if(!neteaseDirectAllowed(track)||!match||deadline-Date.now()<2000)return null;
    var id=String(match.id||'');
    if(!/^\d{1,16}$/.test(id))return null;
    var origin='https://netease-cloud-music-wheat.vercel.app',o={},data=boundedRequest(origin+'/song/detail?ids='+encodeURIComponent(id),850,o);
    function held(outcome){
      if(outcome.status===429||outcome.status===503){saveEvidence('netease_direct_hold_v1',routeHash(),{kind:'transport',status:outcome.status});return true;}return false;
    }
    if(held(o)||!data||Number(data.code)!==200||!Array.isArray(data.songs)||!Array.isArray(data.privileges))return null;
    var song=data.songs.filter(function(x){return x&&String(x.id)===id;})[0];
    var p=data.privileges.filter(function(x){return x&&String(x.id)===id;})[0];
    if(!song||!p||!recordingMatcher(track,[song]).some(function(x){return String(x.id)===id;}))return null;
    if(p.st!==0||!(Number(p.pl)>=999000)||!/^(lossless|hires|jyeffect|jymaster)$/i.test(String(p.plLevel||''))||
       (song.fee!==0&&song.fee!==8)||song.drm||song.encrypted||song.freeTrialInfo||!Array.isArray(p.chargeInfoList))return null;
    if(!p.chargeInfoList.some(function(x){return x&&Number(x.rate)===999000&&x.chargeType===0;}))return null;
    if(deadline-Date.now()<1550)return null;
    o={};var a=boundedRequest(origin+'/song/url/v1?id='+encodeURIComponent(id)+'&level=lossless',Math.min(1400,deadline-Date.now()-650),o);
    if(held(o)||!a||Number(a.code)!==200||!Array.isArray(a.data))return null;
    var d=a.data[0];
    if(!d||String(d.id)!==id||d.code!==200||(d.fee!==0&&d.fee!==8)||d.freeTrialInfo||d.drm||d.encrypted||d.transform||
       String(d.type||'').toLowerCase()!=='flac'||Number(d.expi)<=30)return null;
    var url=String(d.url||'');
    if(/^http:\/\/(?:[a-z0-9-]+\.)*music\.126\.net(?::80)?\//i.test(url))url=url.replace(/^http:/i,'https:').replace(/:80\//,'/');
    if(!neteaseMediaHost(url))return null;
    var expiry=Number(d.expi);if(!isFinite(expiry)||expiry<=30)return null;
    try{myspoti.log('[NETEASE-AUDIO] route=direct result=declared-flac');}catch(ignored){}
    return {url:url,provider:'NetEase',format:'flac',duration:Number(match.duration),isrcMatched:match.matched===true,expiresInMs:Math.min(30000,(expiry-30)*1000)};
  }
  function resolve(track, forDownload, compressedOnly, smartSaver, deadline) {
    deadline=Number(deadline)||Date.now()+7500;
    function boundedRequest(url, limit, outcome) {
      var left=deadline-Date.now(),cap=Math.min(limit,left);
      if(outcome)outcome.cap=Math.max(0,cap);
      if(left<300){if(outcome)outcome.kind='budget';return null;}
      return request(url,cap,outcome);
    }
    if (!track || !track.title || !recordingMatcher || !queryAlias) return null;
    // The URL route is held (provider outage): the catalog search cannot give a stream, skip it.
    if (sharedEvidence('netease_route_hold_v1', routeHash(), Date.now())) return null;
    var rawArtist = artistOf(track);
    if (!rawArtist) return null;
    var targetMs = Number(track.durationMs || (track.duration && track.duration * 1000) || 0);
    // The original recording evidence, not an ASCII-only title, defines a cache hit.
    var key=recordingKey(track,forDownload);
    var requestedBr=compressedOnly ? (smartSaver ? 192 : 320) : 999;
    var missKey=key+'|'+requestedBr,hitHash=evidenceHash(key),missHash=evidenceHash(missKey);
    var start = Date.now(), cache = matchCache[key]||matchCache[missKey], matches = null, searchMs = 0, fromCache = false;
    var force=track._nalivyRefresh===true,sharedMiss={};
    var rootCatalogHash=forDownload?'':rootTransportKey(track);
    if(rootCatalogHash)rootCatalogHash=evidenceHash('catalog-complete|'+rootCatalogHash);
    if(compressedOnly&&rootCatalogHash&&sharedEvidence('netease_root_transport_v1',rootCatalogHash,start)){
      try{myspoti.log('[NC-NETEASE] catalog root-complete-miss reused');}catch(ignored){}
      return null;
    }
    if(!force&&cache&&Array.isArray(cache.matches)&&start-cache.at>=0&&start-cache.at<(cache.matches.length?TTL:matchMissTtl(track))){matches=cache.matches;fromCache=true;}
    if(!matches&&!force){var verified=sharedEvidence('netease_catalog_hits_v1',hitHash,start);if(verified&&cacheableMatches(verified.matches)){matches=verified.matches;fromCache=true;try{myspoti.log('[NC-NETEASE] catalog validated-metadata-cache-hit');}catch(ignored){}}}
    if(!matches&&!force&&missHash){try{sharedMiss=myspoti.storage.get('netease_match_miss_v3')||{};var missUntil=Number(sharedMiss[missHash]);if(missUntil>start&&missUntil<=start+matchMissTtl(track)){matches=[];fromCache=true;}}catch(ignored){}}
    if(fromCache&&matches&&!matches.length){try{myspoti.log('[NC-NETEASE] catalog-match-miss reused');}catch(ignored){}return null;}
    if (!matches) {
      // B614: search the actual catalogue title first, not a rewritten title.
      // One recovery lookup at most; never spend the stream allowance on search.
      // Use the same discovery credit for the known band across Spotify/YTM.
      // Keep the original track untouched for recording validation.
      var searchArtist=rawArtist;
      var query = String(track.title) + ' ' + searchArtist;
      var alias = queryAlias(track);
      var plan=discoveryPlan(track,'netease');
      var localizedQuery=plan.localized,mirrorQuery=plan.mirror;
      var recoveryNeeded=localizedQuery!==query||mirrorQuery!==query;
      var catalogDiagnostic='STREAM_UNCONFIRMED';
      function search(url, cap) {
        var mediaReserve=compressedOnly&&track.ahead!==true&&track._nalivyLowCost!==true&&Number(track._nalivyAudioBudgetMs)>=45000?3000:1500;
        var left=deadline-Date.now()-mediaReserve;
        if(left<300){catalogDiagnostic='BUDGET_EXHAUSTED';return null;}
        var requestOutcome={},answer=boundedRequest(url,Math.min(cap,left),requestOutcome);
        if(!answer&&requestOutcome.diagnostic)catalogDiagnostic=requestOutcome.diagnostic;
        else if(!answer&&requestOutcome.kind==='budget')catalogDiagnostic='BUDGET_EXHAUSTED';
        return answer;
      }
      function catalogSearch(q,cap,label,mirror){
        var before=Date.now(),out=null;
        try{
          out=mirror?gdStudioRequest('netease','search',q,0,Math.min(cap,deadline-Date.now()-1500)):search(SEARCH+'?s='+encodeURIComponent(q)+'&type=1&limit=8&offset=0',cap);
          return out;
        }finally{try{myspoti.log('[NETEASE-PHASE] query='+label+' result='+(out?'response':'inconclusive')+' elapsed_ms='+(Date.now()-before));}catch(ignored){}}
      }
      var foreground=track._nalivyPlaybackFirst===true&&track.ahead!==true&&track._nalivyLowCost!==true&&!forDownload;
      // Offline requests and full foreground playback may use the same bounded transport window.
      // Speculative playback still keeps its short window; search() preserves media time.
      var data = catalogSearch(query,foreground&&Number(track._nalivyAudioBudgetMs)>=45000?4000:(foreground||forDownload)?3000:2200,'original',false);
      var songs = data && data.result && data.result.songs;
      var complete=Array.isArray(songs),candidateCount=complete?songs.length:0;
      songs=complete?songs:[];
      var detailRows=songs.slice(0,16);
      matches=complete?recordingMatcher(track,songs):[];
      if(!matches.length && deadline-Date.now()>=1800){
        var alternate=null,attemptedAlternate=false;
        if(localizedQuery!==query){
          attemptedAlternate=true;
          var clean=catalogSearch(localizedQuery,1500,'canonical-localized',false);
          alternate=clean&&clean.result&&clean.result.songs;
          if(Array.isArray(alternate)){candidateCount+=alternate.length;detailRows=detailRows.concat(alternate.slice(0,16));matches=recordingMatcher(track,songs.concat(alternate));}
          else complete=false;
        }
        // At most one mirror lookup; keep the catalogue-specific localized credit.
        if(!matches.length&&(recoveryNeeded||!candidateCount)){
          if(deadline-Date.now()>=1800){
            attemptedAlternate=true;
            var mirror=catalogSearch(mirrorQuery,foreground?1900:1500,'mirror',true);
            alternate=Array.isArray(mirror)?mirror:(mirror&&mirror.result&&mirror.result.songs);
            if(Array.isArray(alternate)){
              candidateCount+=alternate.length;detailRows=detailRows.concat(alternate.slice(0,16));matches=recordingMatcher(track,songs.concat(alternate));
              if(alternate.some(function(row){return !row||!(Number(row.dt)>0||Number(row.duration)>0);}))complete=false;
            }else complete=false;
          }else complete=false;
        }
        if(attemptedAlternate&&!Array.isArray(alternate))complete=false;
      }else if(!matches.length&&(!songs.length||recoveryNeeded))complete=false;
      // Missing duration is not recording evidence. Only one bounded public
      // metadata lookup, at most two promising IDs, no speculative network.
      if(!matches.length){
        // Discovery-only comparison keeps edition tokens across parentheses/dashes.
        function detailTitle(v){return norm(String(v||'').replace(/[()\[\]]/g,' '));}
        var wantedTitle=detailTitle(alias||track.title),wantedArtist=norm(rawArtist),detailIds=[];
        detailRows.some(function(row){
          if(!row||Number(row.dt)>0||Number(row.duration)>0||row.preview===true||row.sample===true||row.encrypted===true)return false;
          var id=String(row.id||'');
          if(!/^\d{1,16}$/.test(id)||typeof row.id==='number'&&row.id>9007199254740991||!wantedTitle||detailTitle(row.name||row.title)!==wantedTitle)return false;
          var names=row.ar||row.artists||row.artist||[];if(!Array.isArray(names))names=[names];
          var credit=names.some(function(a){var n=norm(typeof a==='object'&&a?a.name:a);return n&&n===wantedArtist;});
          // The already approved localized band alias is valid for discovery only.
          if(!credit&&/^(?:baisha\s*jaws|bai\s*sha\s*jaws|白[鯊鲨]\s*jaws)$/i.test(rawArtist))
            credit=names.some(function(a){return /^(?:baisha\s*jaws|bai\s*sha\s*jaws|白[鯊鲨]\s*jaws)$/i.test(String(typeof a==='object'&&a?a.name:a));});
          if(credit&&detailIds.indexOf(id)<0)detailIds.push(id);
          return detailIds.length>=2;
        });
        if(detailIds.length){
          complete=false; // An incomplete search must not poison the negative cache.
          if(track.ahead!==true&&track._nalivyLowCost!==true&&deadline-Date.now()>=2400){
            var detail=search('https://music.163.com/api/song/detail?ids='+encodeURIComponent('['+detailIds.join(',')+']'),900);
            var rows=detail&&Array.isArray(detail.songs)?detail.songs.slice(0,2):[];
            rows=rows.filter(function(row){return row&&detailIds.indexOf(String(row.id))>=0&&(Number(row.dt)>0||Number(row.duration)>0);});
            if(rows.length)matches=recordingMatcher(track,rows);
            try{myspoti.log('[NETEASE-PHASE] query=detail result='+(matches.length?'hit':'inconclusive')+' requested='+detailIds.length);}catch(ignored){}
          }
        }
      }
      if(!matches.length)try{myspoti.log('[SMART-DIAGNOSTICS] provider=netease quality='+(compressedOnly?'compressed':'lossless')+' stage=catalog reason='+(complete?(candidateCount?'MATCH_REJECTED':'CATALOG_EMPTY'):catalogDiagnostic));}catch(ignored){}
      searchMs = Date.now() - start; NC_DEV_WRITE('[WHALE268] NetEase MATCH: candidati_ammessi='+matches.length+' ricerca_ms='+searchMs);
      try{myspoti.log('[NC-NETEASE] catalog result='+(matches.length?'hit':complete?'miss':'inconclusive')+' candidates='+candidateCount+' accepted='+matches.length+' elapsed_ms='+searchMs);}catch(ignored){}
      // Share only completed nonempty HQ catalogue misses within this exact root.
      // Timeout, empty/partial responses, SOLO, refresh and downloads are excluded.
      if(!compressedOnly&&rootCatalogHash&&complete&&candidateCount>0&&!matches.length)
        saveEvidence('netease_root_transport_v1',rootCatalogHash,{kind:'catalog-complete'},Math.min(SHARED_EVIDENCE_MS,Math.max(1,Number(track._nuvolaRootDeadline)-Date.now())));
      // Keep one entry per key: repeated searches must not evict a newer cache hit.
      if(matches.length||(complete&&candidateCount>0)){
        var cacheKey=matches.length?key:missKey;
        // Refresh FIFO/LRU write order; a reinserted key must have exactly one index.
        var previousIndex=cacheKeys.indexOf(cacheKey);
        if(previousIndex>=0)cacheKeys.splice(previousIndex,1);
        cacheKeys.push(cacheKey);
        matchCache[cacheKey] = {at:Date.now(),matches:matches};
        if(cacheableMatches(matches))saveEvidence('netease_catalog_hits_v1',hitHash,{matches:matches.map(function(r){return {id:String(r.id),duration:Number(r.duration),matched:r.matched===true};})});
        if(!matches.length&&missHash){try{var stamp=Date.now();sharedMiss=myspoti.storage.get('netease_match_miss_v3')||{};Object.keys(sharedMiss).forEach(function(k){if(Number(sharedMiss[k])<=stamp)delete sharedMiss[k];});sharedMiss[missHash]=stamp+matchMissTtl(track);if(complete&&candidateCount>0){var altBrHash=evidenceHash(key+'|'+(compressedOnly?999:320));if(altBrHash)sharedMiss[altBrHash]=stamp+matchMissTtl(track);}var keys=Object.keys(sharedMiss);while(keys.length>32)delete sharedMiss[keys.shift()];myspoti.storage.set('netease_match_miss_v3',sharedMiss);}catch(ignored){}}
      }
      while (cacheKeys.length > 100) {
        var oldest = cacheKeys.shift();
        delete matchCache[oldest];
      }
    }
    var gdHeld=!!sharedEvidence('netease_route_hold_v1',routeHash(),Date.now());
    var rootKey=transportKey(track,forDownload);
    if(rootKey&&sharedEvidence('netease_root_transport_v1',rootKey,Date.now()))return null;
    for (var j=0;j<matches.length;j++) {
      if(gdHeld||deadline-Date.now()<300)break;
      var candidateId = String(matches[j].id);
      var urlKey=key+'|'+candidateId+'|'+requestedBr,urlHash=evidenceHash('url|'+urlKey);
      var lastMiss = urlMisses[urlKey] || 0,stamp=Date.now();
      if(!force&&((lastMiss&&stamp>=lastMiss&&stamp-lastMiss<URL_MISS_MS)||sharedEvidence('netease_url_absence_v1',urlHash,stamp))){try{myspoti.log('[NETEASE-AUDIO] result=confirmed-url-absence-cache-hit quality='+(compressedOnly?'aac':'flac'));}catch(ignored){}NC_DEV_WRITE('[WHALE268] NetEase URL: negativo in cache, nuova richiesta saltata');continue;}
      if (lastMiss) delete urlMisses[urlKey];
      var urlStart=Date.now(),urlOutcome={},urlCap=2500;
      // Only foreground coverage may borrow unused lane time. Preserve the
      // caller deadline, a small return margin and one possible second ID.
      if(track._nalivyPlaybackFirst===true&&track.ahead!==true&&track._nalivyLowCost!==true&&!forDownload){
        var left=deadline-urlStart-250;
        var reserve=j+1<matches.length&&left>=2900?1000:0;
        // NetEase only: use spare foreground time for the same request; keep the
        // historical cap when the lane has no spare budget. No extra requests.
        var wideNetEase=left>=10000||((track._nalivySoloSource==='sourceNetEase'||track._nalivySoloSource==='labNetEaseCompressed')&&left>=5500);
        urlCap=Math.max(0,Math.min(wideNetEase?4500:3200,left-reserve));
        if(urlCap<300)break;
      }
      function candidateLog(phase,kind){try{myspoti.log('[NETEASE-AUDIO] candidate='+(j+1)+'/'+matches.length+' quality='+(compressedOnly?'aac':'flac')+' phase='+phase+' result='+kind+' http='+(urlOutcome.status||0)+' cap_ms='+(urlOutcome.cap||Math.min(urlCap,Math.max(0,deadline-urlStart)))+' elapsed_ms='+(Date.now()-urlStart));}catch(ignored){}}
      candidateLog('request','start');
      var d=gdStudioRequest('netease','url',candidateId,requestedBr,urlCap,urlOutcome,boundedRequest); NC_DEV_WRITE('[WHALE268] NetEase URL: risposta='+(d?'presente':'assente')+' br_richiesto='+requestedBr);
      candidateLog('response',d?(String(d.url||'').trim()?'url-present':Object.prototype.hasOwnProperty.call(d,'url')?'url-absent':'invalid-response'):(urlOutcome.kind||'unknown'));
      if(urlOutcome.kind==='cancelled')return null;
      // A real service-wide throttle/unavailable response is route health, not a track miss.
      // Never open on an empty descriptor, timeout, 401/403 or an unconfirmed response.
      // One foreground retry for an unhinted transient 503; never retry a 429 or a server-directed hold.
      if(urlOutcome.status===503&&urlOutcome.retryAfterMs==null&&track._nalivyPlaybackFirst===true&&track.ahead!==true&&track._nalivyLowCost!==true&&!forDownload&&deadline-Date.now()>=1700){
        var firstOutcome=urlOutcome;urlOutcome={};urlCap=Math.min(1400,deadline-Date.now()-250);
        candidateLog('retry-request','transient-503');
        d=gdStudioRequest('netease','url',candidateId,requestedBr,urlCap,urlOutcome,boundedRequest);
        candidateLog('retry-response',d?(String(d.url||'').trim()?'url-present':'url-absent'):(urlOutcome.kind||'unknown'));
        if(urlOutcome.kind==='cancelled')return null;
        if(!d&&!urlOutcome.status)urlOutcome=firstOutcome;
      }
      // 5xx from the URL provider (GD Studio 521/502/520...) is a route outage: hold it 5 min,
      // like a 503, instead of asking it again on every song and every lossy pass.
      if(urlOutcome.status===429||urlOutcome.status===503||urlOutcome.status>=500){holdNetEaseRoute(urlOutcome);break;}
      // One transport timeout means the GD Studio stream route is not answering: do not
      // spend the same time on other IDs or on the lossy lane for this same song.
      if(rootKey&&!d&&!urlOutcome.status&&urlOutcome.kind==='transport'&&urlOutcome.cap>=1000){
        saveEvidence('netease_root_transport_v1',rootKey,{kind:'request-transport'},20000);
        try{myspoti.log('[NETEASE-AUDIO] root=transport-exhausted next=independent-source');}catch(ignored){}
        break;
      }
      var url=d && String(d.url || '').trim();
      // NETEASE614: same URL normalization already used by the Colibri/JioSaavn path.
      // Only normalize the scheme; retain host, path, query and codec evidence.
      if (/^http:\/\//i.test(url)) {
        url=url.replace(/^http:/i,'https:');
        NC_DEV_WRITE('[NETEASE614] NetEase stream URL normalized to HTTPS');
      }
      if (!/^https:\/\//i.test(url)) {
        NC_DEV_WRITE('NetEase FAST: URL assente/non HTTPS per id=' + candidateId +
          ' (risposta=' + (d ? 'presente' : 'vuota') + ')');
        // Null transport response is not a catalog/format miss.
        if(d&&Object.prototype.hasOwnProperty.call(d,'url')&&(d.url===null||typeof d.url==='string'&&!d.url.trim())&&urlOutcome.kind==='response'&&urlOutcome.status>=200&&urlOutcome.status<300){urlMisses[urlKey]=Date.now();saveEvidence('netease_url_absence_v1',urlHash,{kind:'url-absent'});}
        else candidateLog('admission',d?'url-invalid':'inconclusive');
        // Bounded negative cache: avoid retaining old IDs indefinitely.
        var missIds = Object.keys(urlMisses);
        if (missIds.length > 80) {
          for (var mi=0;mi<missIds.length;mi++) {
            if (Date.now() - urlMisses[missIds[mi]] >= URL_MISS_MS) delete urlMisses[missIds[mi]];
          }
          missIds = Object.keys(urlMisses);
          if (missIds.length > 80) delete urlMisses[missIds[0]];
        }
        continue;
      }
      var metrics=gdAudioMetrics(d,targetMs,compressedOnly);
      if(metrics.preview){candidateLog('admission','preview-size-or-protection');continue;}
      var codecEvidence=neteaseCodecEvidence(d,url),actualCodec=codecEvidence.codec;
      if(compressedOnly&&!/^(aac|mp3)$/.test(actualCodec)||!compressedOnly&&actualCodec!=='flac'){
        candidateLog('admission','codec-rejected');
        try{myspoti.log('[NETEASE-CODEC] requested='+(compressedOnly?'aac':'flac')+' declared='+actualCodec+' evidence='+codecEvidence.source);}catch(ignored){}
        continue;
      }
      // Wrong-audio guard: the FLAC header (STREAMINFO) carries the real length.
      // A URL that serves a different recording (e.g. the same title by another
      // artist) is refused, so the next lane (Qobuz FLAC) can play the right song.
      var wantMs=Number(matches[j].duration||0)||targetMs;
      if (wantMs>0) {
        var flacSec=neteaseFlacSeconds(url,deadline);
        if (flacSec>0) {
          var drift=Math.abs(flacSec*1000-wantMs);
          if (drift>Math.max(4000,Math.min(NALIVY_CORE_MATCH.toleranceMs(track),6000))) {
            candidateLog('admission','duration-mismatch');
            try{myspoti.log('[NETEASE-AUDIO] wrong-audio rejected id='+candidateId+' file_ms='+Math.round(flacSec*1000)+' want_ms='+Math.round(wantMs));}catch(ignored){}
            continue;
          }
        }
      }
      var bits=Number(d.bitDepth || d.bit_depth || d.bits || 0);
      var rate=Number(d.sampleRate || d.sample_rate || d.samplingRate || 0);
      var kbps=metrics.kbps;
      candidateLog('admission','descriptor');
      try{myspoti.log('[NETEASE-CODEC] admitted='+actualCodec+' evidence='+codecEvidence.source);}catch(ignored){}
      return {url:url,provider:'NetEase',format:actualCodec,
        duration:matches[j].duration || targetMs,isrcMatched:matches[j].matched===true,
        bitDepth:bits,sampleRate:rate,kbps:kbps,
        requestedKbps:compressedOnly?requestedBr:undefined,
        neteaseDiagnostic:{searchMs:searchMs,urlMs:Date.now()-urlStart,cached:fromCache,
          format:actualCodec.toUpperCase(),bits:bits,rate:rate,kbps:kbps,
          codecEvidence:codecEvidence.source}};
    }
    if(!compressedOnly&&!forDownload&&matches.length&&neteaseDirectAllowed(track)&&deadline-Date.now()>=2000){
      var direct=neteaseDirectFlac(track,matches[0],deadline,boundedRequest);if(direct)return direct;
    }
    return null;
  }
  return {resolve:resolve,clearCache:clearMatchCache,hasValidatedMatch:hasValidatedMatch,admissionReason:admissionReason,discoveryPlan:discoveryPlan,configureRecording:function(matcher,alias){
    recordingMatcher=matcher;queryAlias=alias;matchCache={};cacheKeys=[];urlMisses={};
  }};
})();
/* ── Recording matcher used by NetEase and JioSaavn (strict title/artist/duration/ISRC) ── */
var NALIVY_CORE_MATCH = (function () {
  var EDITION_RE = /\b(live|dal vivo|in concerto|concerto|unplugged|remix|rmx|acoustic|acustica|acustico|instrumental|karaoke|cover|slowed|sped up|nightcore|demo|radio edit|extended|club mix|tour|concert)\b|\u73b0\u573a|\u6f14\u5531\u4f1a|\u30e9\u30a4\u30d6|\u30e9\u30a4\u30f4|\ub77c\uc774\ube0c|\u043a\u0430\u0432\u0435\u0440|\u0440\u0435\u043c\u0438\u043a\u0441/i;

  function fold(s) {
    var t = String(s == null ? '' : s).toLowerCase();
    try { t = t.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); } catch (ignored) {}
    return t;
  }
  function cleanTitle(s) {
    var t = fold(s);
    t = t.replace(/\((?:[^()]*)\)|\[[^\[\]]*\]|\{[^{}]*\}/g, ' ');
    t = t.replace(/\s(?:-|\u2013|\u2014)\s*(?:live|remix|acoustic|instrumental|karaoke|demo|edit|mix)\b.*$/i, ' ');
    return t.replace(/[^a-z0-9\u00c0-\u024f\u0400-\u04ff\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]+/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function edition(s) {
    var m = EDITION_RE.exec(fold(s));
    return m ? String(m[0]).toLowerCase() : '';
  }
  function jaroWinkler(a, b) {
    if (a === b) return 1;
    var la = a.length, lb = b.length;
    if (!la || !lb) return 0;
    var range = Math.max(0, Math.floor(Math.max(la, lb) / 2) - 1);
    var ma = new Array(la), mb = new Array(lb), i, j;
    for (i = 0; i < la; i++) ma[i] = false;
    for (j = 0; j < lb; j++) mb[j] = false;
    var matches = 0;
    for (i = 0; i < la; i++) {
      var lo = Math.max(0, i - range), hi = Math.min(lb - 1, i + range);
      for (j = lo; j <= hi; j++) {
        if (mb[j] || a.charAt(i) !== b.charAt(j)) continue;
        ma[i] = true; mb[j] = true; matches++; break;
      }
    }
    if (!matches) return 0;
    var t = 0, k = 0;
    for (i = 0; i < la; i++) {
      if (!ma[i]) continue;
      while (k < lb && !mb[k]) k++;
      if (k < lb && a.charAt(i) !== b.charAt(k)) t++;
      k++;
    }
    var jaro = (matches / la + matches / lb + (matches - t / 2) / matches) / 3;
    var prefix = 0;
    for (i = 0; i < Math.min(4, la, lb); i++) { if (a.charAt(i) === b.charAt(i)) prefix++; else break; }
    return jaro + prefix * 0.1 * (1 - jaro);
  }
  function titleSim(a, b) {
    if (!a || !b) return 0;
    if (a === b) return 1;
    var A = a.split(' '), B = b.split(' '), set = {}, i, hits = 0;
    for (i = 0; i < B.length; i++) set[B[i]] = true;
    for (i = 0; i < A.length; i++) if (set[A[i]]) hits++;
    var overlap = hits / Math.max(1, Math.max(A.length, B.length));
    var jw = (a.length <= 80 && b.length <= 80) ? jaroWinkler(a, b) : 0;
    return Math.max(overlap, jw);
  }
  function artistsOf(v) {
    if (v == null) return [];
    if (typeof v === 'string') {
      return v.split(/\s*(?:,|&|;|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\bwith\b)\s*/i)
        .map(function (s) { return s.trim(); }).filter(Boolean);
    }
    if (Object.prototype.toString.call(v) === '[object Array]') {
      return v.map(function (a) {
        if (typeof a === 'string') return a;
        return a && (a.name || a.artistName || '') || '';
      }).filter(Boolean);
    }
    if (typeof v === 'object') return artistsOf(v.name || v.artist || '');
    return [];
  }
  function nameTokens(s) {
    return fold(s).replace(/[^a-z0-9À-ɏͰ-ۿऀ-ॿ぀-ヿ㐀-鿿가-힯]+/g, ' ')
      .trim().split(/\s+/).filter(Boolean);
  }
  function artistNameSim(w, c) {
    if (!w || !c) return 0;
    if (w === c) return 1;
    var wc = w.replace(/[^a-z0-9À-ɏͰ-ۿऀ-ॿ぀-ヿ㐀-鿿가-힯]+/g, '');
    var cc = c.replace(/[^a-z0-9À-ɏͰ-ۿऀ-ॿ぀-ヿ㐀-鿿가-힯]+/g, '');
    if (wc && wc === cc) return 1;
    var W = w.split(' '), C = c.split(' '), i;
    var shortN = W.length <= C.length ? W : C, longN = W.length <= C.length ? C : W;
    if (shortN.length && longN.length > shortN.length) {
      var all = true;
      for (i = 0; i < shortN.length; i++) if (longN.indexOf(shortN[i]) < 0) { all = false; break; }
      if (all) return 0.9;
    }
    // Compact containment only when the shorter name is most of the longer one.
    var lo = Math.min(wc.length, cc.length), hi = Math.max(wc.length, cc.length);
    if (lo >= 4 && hi > 0 && lo / hi >= 0.75 && (wc.indexOf(cc) >= 0 || cc.indexOf(wc) >= 0)) return 0.85;
    // Near-spelling only: same initial, balanced length, and shared words for multi-word names.
    var jw = jaroWinkler(w, c);
    if (w.charAt(0) !== c.charAt(0)) jw *= 0.55;
    if (Math.min(w.length, c.length) / Math.max(w.length, c.length) < 0.5) jw *= 0.75;
    if (W.length > 1 && C.length > 1) {
      var hits = 0;
      for (i = 0; i < W.length; i++) if (C.indexOf(W[i]) >= 0) hits++;
      jw *= 0.65 + 0.35 * ((2 * hits) / (W.length + C.length));
    }
    return jw;
  }
  function artistSim(wanted, cand) {
    var W = artistsOf(wanted), C = artistsOf(cand), best = 0, i, j;
    if (!W.length || !C.length) return 0;
    for (i = 0; i < W.length; i++) {
      var w = nameTokens(W[i]).join(' ');
      if (!w) continue;
      for (j = 0; j < C.length; j++) {
        var c = nameTokens(C[j]).join(' ');
        if (!c) continue;
        var s = artistNameSim(w, c);
        if (s > best) best = s;
      }
    }
    return best;
  }
  function hasArtist(track) { return artistsOf(track && (track.artist || track.artists)).length > 0; }
  function toleranceMs(track) {
    var raw = track && track.matchToleranceMs;
    if (raw === undefined || raw === null || raw === '') {
      try { raw = myspoti.settings.get('matchToleranceMs'); } catch (ignored) {}
    }
    var n = Number(raw);
    if (!isFinite(n) || n < 0) n = 15000;
    return Math.min(30000, Math.round(n));
  }
  function scoreOne(track, cand) {
    if (!track || !track.title || !cand || !cand.title) return null;
    var wantTitle = String(track.title), candTitle = String(cand.title);
    var wc = cleanTitle(wantTitle), cc = cleanTitle(candTitle);
    var tSim = titleSim(wc, cc);
    if (tSim < 0.80) return null;
    // Without a wanted artist there is nothing to compare: stay neutral instead of guessing.
    var aSim = hasArtist(track) ? artistSim(track.artist || track.artists, cand.artists || cand.artist) : 0.7;
    if (aSim < 0.45) return null;
    var wantEd = edition(wantTitle), candEd = edition(candTitle);
    if (candEd && candEd !== wantEd) return null;
    var wd = Number(track.durationMs || 0), cd = Number(cand.durationMs || 0);
    var tol = toleranceMs(track);
    if (wd > 0 && cd > 0 && Math.abs(wd - cd) > tol) return null;
    var isrcW = String(track.isrc || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    var isrcC = String(cand.isrc || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    if (isrcW && isrcC && isrcW !== isrcC) return null;
    var matched = !!(isrcW && isrcC && isrcW === isrcC);
    var durSim = (wd > 0 && cd > 0) ? Math.max(0, 1 - Math.abs(wd - cd) / Math.max(12000, tol)) : 0.5;
    var score = Math.round(tSim * 70 + aSim * 20 + durSim * 10 + (matched ? 5 : 0));
    return { score: Math.max(1, Math.min(100, score)), matched: matched, durationMs: wd > 0 ? wd : cd };
  }
  function netease(track, songs) {
    var out = [];
    if (Object.prototype.toString.call(songs) !== '[object Array]') return out;
    for (var i = 0; i < songs.length; i++) {
      var row = songs[i];
      if (!row) continue;
      var artists = row.ar || row.artists || row.artist || '';
      if (Object.prototype.toString.call(artists) === '[object Array]') {
        artists = artists.map(function (a) { return typeof a === 'string' ? a : (a && a.name) || ''; });
      }
      var cand = {
        id: String(row.id),
        title: String(row.name || row.title || ''),
        artists: artists,
        album: (row.al && row.al.name) || row.album || '',
        durationMs: Number(row.dt || row.duration || row.durationMs) || 0,
        isrc: row.isrc || ''
      };
      var ev = scoreOne(track, cand);
      if (ev) out.push({ id: cand.id, duration: ev.durationMs, matched: ev.matched, score: ev.score });
    }
    out.sort(function (a, b) { return b.score - a.score; });
    return out.slice(0, 4);
  }
  function jio(track, cand) {
    if (!cand) return null;
    var ev = scoreOne(track, {
      id: cand.id,
      title: cand.title,
      artists: cand.artists,
      isrc: cand.isrc,
      durationMs: Number(cand.duration) * 1000 || 0
    });
    if (!ev) return null;
    return { id: cand.id, score: ev.score, matched: ev.matched, duration: ev.durationMs };
  }
  function alias() { return ''; }
  function relayCandidate(mapped) {
    if (!mapped) return null;
    var dur = Number(mapped.duration || 0);
    if (dur > 5400) dur = dur / 1000;
    return { id: mapped.id, title: String(mapped.title || ''), artists: artistsOf(mapped.artist), album: String(mapped.album || ''), durationMs: dur > 0 ? Math.round(dur * 1000) : 0, isrc: mapped.isrc || '' };
  }
  var relay = {
    evaluate: function (mapped, track) {
      if (this.incompatibleEdition(mapped, track)) return null;
      return scoreOne(track, relayCandidate(mapped));
    },
    titleScore: function (mapped, track) { return Math.round(titleSim(cleanTitle(track && track.title), cleanTitle(mapped && mapped.title)) * 100) / 100; },
    sameTitle: function (mapped, track) {
      var a = cleanTitle(track && track.title), b = cleanTitle(mapped && mapped.title);
      return !!a && a === b;
    },
    artistScore: function (mapped, track) { return Math.round(artistSim(track && (track.artist || track.artists), mapped && mapped.artist) * 100) / 100; },
    hasArtist: hasArtist,
    durationDelta: function (mapped, track) {
      var w = Number(track && track.durationMs || 0), c = Number(mapped && mapped.duration || 0);
      if (c > 5400) c = c / 1000;
      if (!w || !c) return Infinity;
      return Math.abs(w - c * 1000) / 1000;
    },
    incompatibleEdition: function (mapped, track) {
      var wantEd = edition(track && track.title), candEd = edition(mapped && mapped.title), verEd = edition(mapped && mapped.version);
      return !!(candEd && candEd !== wantEd) || !!(verEd && verEd !== wantEd);
    }
  };
  return { netease: netease, jio: jio, alias: alias, relay: relay, toleranceMs: toleranceMs };
})();

NETEASE_FAST.configureRecording(NALIVY_CORE_MATCH.netease, NALIVY_CORE_MATCH.alias);
NC_JIOSAAVN.configureRecording(NALIVY_CORE_MATCH.jio, null);

/* ── YTM / YTV · lossy AAC and OPUS (Aura YTM module, mauro-ytm-aac.js) ──────────────── */
/* YouTube Music Download Helper — Orpheon(旧Myspoti)向けdownload-source拡張
 * Copyright (C) 2026 y-exe
 * SPDX-License-Identifier: GPL-3.0-only
 * 照合の基準は私のMyspotiフォークから、アルバム加減・リマスター減点の発想はspotDLから
 * (出典: THIRD_PARTY_NOTICES.md)。Spotify音源・アカウント・外部サーバーは使わない。
 */
var NC_YTM = (function () {
    'use strict';
    var MUSIC = 'https://music.youtube.com/youtubei/v1/search?prettyPrint=false';
    var API = 'https://youtubei.googleapis.com/youtubei/v1/';
    // クライアント/セッション項目はNewPipeExtractorとyt-dlpに準拠。動的なコード実行はしない。
    var AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15';
    var CREDITS = /\s*[〔【][^〕】]*cv\s*[:：][^〕】]*[〕】]/gi;
    // 版違いの語(別録音の確実な印)。曲名に同じ語を含まない候補は拒否する。
    // リマスター表記は下のREMASTERへ: 公式masterの表記に付くことが多く、拒否ではなく減点。
    var VERSIONS = /\b(live|cover|remix|acoustic|instrumental|karaoke|slowed|sped[ -]?up|nightcore|reverb|8d)\b|ライブ|カバー|歌ってみた|弾いてみた|カラオケ|オルゴール|라이브|커버|리믹스|노래방|부르기|翻唱|现场|現場|混音|卡拉ok|伴奏|кавер|караоке|ремикс|инструментал|লাইভ|কভার|রিমিক্স|ক্যারাওকে|ইনস্ট্রুমেন্টাল|லைவ்|கவர்|ரீமிக்ஸ்|கரோக்கே|లైవ్|కవర్|రీమిక్స్|కరోకే|ಲೈವ್|ಕವರ್|ರೀಮಿಕ್ಸ್|ಕರಾಯೋಕೆ|ലൈവ്|കവർ|റീമിക്സ്|കരോക്കെ|લાઈવ|કવર|રીમિક્સ|કેરોકે|ਲਾਈਵ|ਕਵਰ|ਰੀਮਿਕਸ|ਕਰਾਓਕੇ|زنده|کاور|ریمیکس|بی‌کلام|بی کلام|لائیو|کور|ریمکس|ცოცხალი|ქავერი|რემიქსი|կենդանի|քավեր|ռեմիքս|ቀጥታ|ካቨር|ሪሚክስ|တိုက်ရိုက်|ផ្ទាល់/gi;
    // リマスター表記(減点対象)。「(Remastered 2011)」等。
    var REMASTER = /\bremaster(?:ed)?\b/gi;
    // 検索は曲の表記言語を優先し、英語をフォールバックに(全地域で索引されている)。
    var LANG = {
        ja: ['ja', 'en'], ko: ['ko', 'en'], zh: ['zh-TW', 'zh-CN', 'en'],
        ru: ['ru', 'en'], ar: ['ar', 'en'], hi: ['hi', 'en'], th: ['th', 'en'],
        el: ['el', 'en'], he: ['he', 'en'], latin: ['en'],
        bn: ['bn', 'en'], ta: ['ta', 'en'], te: ['te', 'en'], kn: ['kn', 'en'], ml: ['ml', 'en'],
        gu: ['gu', 'en'], pa: ['pa', 'en'], fa: ['fa', 'en'], ur: ['ur', 'en'],
        lo: ['lo', 'en'], my: ['my', 'en'], km: ['km', 'en'], ka: ['ka', 'en'], hy: ['hy', 'en'],
        am: ['am', 'en'],
    };
    var REGION = { ja: 'JP', ko: 'KR', 'zh-TW': 'TW', 'zh-CN': 'US', en: 'US', ru: 'RU',
        ar: 'SA', hi: 'IN', th: 'TH', el: 'GR', he: 'IL', bn: 'IN', ta: 'IN', te: 'IN',
        kn: 'IN', ml: 'IN', gu: 'IN', pa: 'IN', fa: 'US', ur: 'PK', lo: 'LA', my: 'MM',
        km: 'KH', ka: 'GE', hy: 'AM', am: 'ET' };
    var cache = {};
    // 返す音源の実用上限(1GiB)。公式楽曲でこれを超えるのは異常値(誤提供・汚染)扱いにする。
    var MAX_SIZE = 1073741824;
    // 検索クライアントの版。本体がHTTP 400/403で拒否してきたときだけ予備の版に切り替える。
    var CLIENT_VERSIONS = ['1.20251013.03.00', '1.20241111.01.00'], CLIENT = 0;
    // 匿名セッション(visitorData)は1時間だけ再利用する。ダウンロード1件ごとの取得要求を省く。
    var SESSION = null;

    // ユーザーに見える文字はmyspoti.locale(本体の表示言語)に従う。当て方はmanifestの
    // translationsと同じ(完全一致→基言語→英語)。訳はi18n.jsonからpack時に差し込まれる。
    var MESSAGES = {
        // 台帳待ちの開始(1回だけ出る)。
        'waiting-cap': {
            en: "Waiting: YouTube Music's per-minute cap is near",
        },
        // 本体の台帳も満ちて待ちきれないときに投げる(本体はこの曲を後で再試行する)。
        'rate-limited-throw': {
            en: 'YouTube Music is rate limited, please try again in a minute',
        },
        // 本体の毎分上限に触れて待機に入るとき(1回だけ出る)。
        'rate-limited-log': {
            en: 'Rate limited by the per-minute cap, waiting',
        },
        // 検索が予算内で答えなかった(8回とも失敗)。
        'search-no-answer': {
            en: 'YouTube Music did not answer the search',
        },
        // 検索応答にerrorが入っていた。
        'search-refused': {
            en: 'YouTube Music refused the search',
        },
        // 匿名セッション(visitorData)の取得に失敗した。
        'session-failed': {
            en: 'Could not get an anonymous YouTube Music session',
        },
        // player応答のplayabilityStatusがOK以外({0}: その値)。
        'audio-failed': {
            en: 'Could not get the audio: {0}',
        },
        // 範囲取得(先頭・末尾)が206で答えなかった({0}: 3xxまたはステータス)。
        'range-refused': {
            en: 'Range requests refused (HTTP {0})',
        },
        // 範囲取得の応答検査中の例外。
        'audio-verify-failed': {
            en: 'Could not verify the audio URL',
        },
        // status: 台帳が温かく、保存の枠を消費しないよう確認を省いたときのdetail。
        'status-skipped': {
            en: 'Status check skipped: the per-minute cap is near',
        },
        // status: 応答はあるがYouTube Musicに届かなかった({0}: HTTPステータス)。
        'status-unreachable': {
            en: 'Could not reach YouTube Music (HTTP {0})',
        },
        // status: タイムアウト・DNS失敗など、本当に届かないときのdetail。
        'status-offline': {
            en: 'Cannot reach YouTube Music right now',
        },
        // status: 想定外の例外で確認できなかった({0}: 例外の要約)。
        'status-error': {
            en: 'Status check failed, showing as live: {0}',
        },
        // 1巡目で公式曲が見つからず2巡目に入るとき。
        'research': {
            en: 'No official song in the rankings, searching again',
        },
        // 検索または音源取得で例外が起きた({0}: 要約した例外)。
        'hook-failed': {
            en: 'Search or fetch failed: {0}',
        },
        // 一致候補はあったが、どの音源も取得・検査を通らなかった。
        'candidates-not-fetched': {
            en: 'Found matching candidates but could not fetch the audio',
        },
        // 一致候補もなく予算を使い切った(見つからない扱い)。
        'not-found': {
            en: 'No official song matched beyond doubt',
        },
    };
    // i18n.jsonの訳の差し込み位置(pack.jsがこの行を置き換える。単体では英語で動く)。
    var MESSAGES_I18N = null;
    if (MESSAGES_I18N) {
        Object.keys(MESSAGES_I18N).forEach(function (id) {
            var langs = MESSAGES_I18N[id], target = MESSAGES[id];
            if (!target) return;
            Object.keys(langs).forEach(function (lang) { if (lang !== 'en') target[lang] = langs[lang]; });
        });
    }
    // AndroidのLegacyコード→BCP 47の基言語。
    var LANG_ALIAS = { iw: 'he', in: 'id', fil: 'tl', no: 'nb' };
    // 本体の表示言語をBCP 47風に正規化して小文字化する(ja_JP → ja-jp)。毎回読み直す。
    function localeTag() {
        var tag = '';
        try { tag = String(myspoti.locale || ''); } catch (e) {}
        return tag.replace(/_/g, '-').toLowerCase();
    }
    // {0}の置き換え付き。引数はすべて文字列化し、undefinedは空にする。
    function T(id) {
        var msg = MESSAGES[id], tag = localeTag(), text = '';
        if (!msg) return id;
        if (tag) {
            var base = tag.split('-')[0];
            text = msg[tag] || msg[LANG_ALIAS[base] || base] || '';
        }
        return text || msg.en;
    }
    function TF(id) {
        var text = T(id);
        for (var i = 1; i < arguments.length; i++) {
            text = text.replace(new RegExp('\\{' + (i - 1) + '\\}', 'g'),
                arguments[i] == null ? '' : String(arguments[i]));
        }
        return text;
    }

    // ログにはURL等を出さない。本体のエラーメッセージの形式が変わっても1箇所で直る。
    function scrub(message) {
        return String(message).replace(/https?:\/\/\S+/g, '<address>');
    }

    // 照合の内情。実機ではmyspoti.debugが無いので出ない。PCハーネス(scripts/harness.js)
    // でどのゲートが落としたか・何点で通ったかを見るためのもの。
    function note(message) {
        if (myspoti.debug) NC_DEV_WRITE(message);
    }

    // 本体は拡張ごとに120リクエスト/分の上限(スライド窓)。連続保存で触れると以後の
    // 検索が全滅するため、自前の台帳で上限到達前に待機する。
    // PCハーネス(myspoti.debugあり)では上限を実質解除し、多数曲の一括照合検証が
    // レート制限で途切れないようにする。
    var LIMIT = myspoti.debug ? 600 : 90, WINDOW_MS = 60000, REQUESTS = [], NOTED = false;
    function balance() {
        var now = Date.now();
        while (REQUESTS.length && now - REQUESTS[0] >= WINDOW_MS) REQUESTS.shift();
        return LIMIT - REQUESTS.length;
    }
    var BUDGET = 'hook budget reached';
    var WAITED = 0;
    // 本体がresults機能(outcome応答)に対応しているか。旧本体にはfeaturesが無い。
    function hasResults() {
        try { return myspoti.features != null && myspoti.features.indexOf('results') >= 0; } catch (e) { return false; }
    }
    // レート制限で答えられないときのoutcome。本体はこの拡張を台帳が空くまで脇に置く
    // (30秒〜15分に丸められる)。曲は「見つからない」ではなく「後で再試行」になる。
    function rateLimited() {
        var wait = REQUESTS.length ? REQUESTS[0] + WINDOW_MS - Date.now() + 200 : 60000;
        return { outcome: 'rate-limited', retryAfterMs: Math.max(30000, Math.min(wait, 900000)) };
    }
    // results対応の本体には投げずにoutcomeで答えるための目印付きエラー。
    function rateLimitedError() {
        var e = new Error(T('rate-limited-throw'));
        e.rateLimited = true;
        return e;
    }
    function sleep(ms) {
        if (!(myspoti.util && typeof myspoti.util.sleep === 'function') || !(ms > 0)) return;
        var step = Math.min(ms, 1800);
        try { myspoti.util.sleep(step); } catch (e) { throw new Error(BUDGET); }
        WAITED += step;
    }
    // フック予算は短い。1回の呼び出しで待機は1分相当まで。
    function govern() {
        while (balance() <= 0 && WAITED < 13000) {
            if (!NOTED) { NC_DEV_WRITE(T('waiting-cap')); NOTED = true; }
            var until = REQUESTS[0] + WINDOW_MS - Date.now() + 50;
            sleep(Math.max(300, Math.min(until, 1800)));
        }
        REQUESTS.push(Date.now());
    }
    function gpost(url, body, opts) {
        govern();
        return myspoti.http.post(url, body, opts);
    }
    function grequest(options) {
        govern();
        return myspoti.http.request(options);
    }

    function normalized(value) {
        var s = String(value || '');
        if (typeof s.normalize === 'function') s = s.normalize('NFKC');
        else {
            s = s.replace(/[！-～]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 65248); });
            var half = 'ｦｧｨｩｪｫｬｭｮｯｰｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜﾝ';
            var full = 'ヲァィゥェォャュョッーアイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワン';
            s = s.replace(/[ｦ-ﾝ]/g, function (c) { return full.charAt(half.indexOf(c)); });
            s = s.replace(/([カキクケコサシスセソタチツテトハヒフヘホ])ﾞ/g, function (_, c) { return String.fromCharCode(c.charCodeAt(0) + 1); })
                .replace(/([ハヒフヘホ])ﾟ/g, function (_, c) { return String.fromCharCode(c.charCodeAt(0) + 2); })
                .replace(/ウﾞ/g, 'ヴ').replace(/　/g, ' ');
        }
        // アラビア語の表記ゆれ(ハムザ・マクサ・母音記号)を比較の前に1文字に畳む。
        s = s.replace(/[\u064b-\u065f\u0670\u0640]/g, '')
            .replace(/[\u0622\u0623\u0625\u0671]/g, '\u0627')
            .replace(/\u0649/g, '\u064a')
            .replace(/\u0629/g, '\u0647');
        // 記号を使った転写差(KE$HA / Kesha)。
        s = s.replace(/\$/g, 's');
        return s.toLowerCase();
    }
    // 拉丁字・ギリシャ字・キリル字のダイアクリティカルマーク(é à ế ơ ư ё…)を1字ずつ分解して
    // 捨て、ASCIIに畳む。ストアとYouTubeで記号の有無が分かれるため(Phước/Phuoc、
    // Cariño/Carino、Blasé/Blase)。文字列全体をNFDにするとハングル・かなが崩れるので1字単位。
    function letters(value) {
        var s = normalized(value);
        if (typeof s.normalize === 'function') {
            s = s.replace(/[\u00c0-\u024f\u0370-\u04ff\u1e00-\u1eff]/g, function (c) {
                return c.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
            });
        }
        // NFDで分解されない特殊文字。đ(ベトナム語)・eth・thorn・エスツェット等。
        s = s.replace(/\u0111/g, 'd').replace(/\u00f0/g, 'd').replace(/\u00fe/g, 'th')
            .replace(/\u00df/g, 'ss').replace(/\u00e6/g, 'ae').replace(/\u0153/g, 'oe')
            .replace(/\u00f8/g, 'o').replace(/\u0142/g, 'l');
        return s.replace(/[^a-z0-9\u00c0-\u024f\u0370-\u06ff\u0900-\u097f\u0980-\u09ff\u0a00-\u0a7f\u0a80-\u0aff\u0b00-\u0b7f\u0b80-\u0bff\u0c00-\u0c7f\u0c80-\u0cff\u0d00-\u0d7f\u0e00-\u0e7f\u0e80-\u0eff\u1000-\u109f\u10a0-\u10ff\u1200-\u137f\u1780-\u17ff\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/g, '');
    }
    // 公式側の丸括弧注記(映画・主題歌・OST・アーティスト別名)は情報でない。含む括弧だけ外す。
    var ANNOTATION = /主題曲|主题曲|片尾曲|插曲|電影|电影|電視劇|电视剧|主題歌|映画|劇場版|ドラマ|OST|soundtrack|theme song|韓劇|韩剧|\bfrom\b/i;
    function stripNotes(s) {
        return s.replace(/[（(【\[][^（(【\[）)】\]]*[）)】\]]/g, function (group) {
            return ANNOTATION.test(group) ? ' ' : group;
        });
    }
    // ストア側の接尾語。ダッシュ型(リマスター・シングル版・サントラ出典)とコラボ型(with …)。
    // 両側の曲名に同じ切断を入れる。YTM側に同じ注記があれば消え合うだけで、判断は題名と長さに任せる。
    var SUFFIX_DASH = /\s*[-\u2013\u2014]\s*(?:from\s+.*|remaster(?:ed)?(?:\s*\(?\d{4}\)?)?|(?:single|album|radio|mono|stereo)\s+(?:version|edit|mix)(?:\s*\/\s*(?:mono|stereo))?|(?:version|edit|mix)\s*\/\s*(?:mono|stereo))$/i;
    var SUFFIX_PAREN = /\s*[(\[](?:(?:\d{4}\s+)?remaster(?:ed)?(?:\s*[([]?\d{4}[)\]]?)?|(?:single|album|radio|mono|stereo)\s+(?:version|edit|mix)(?:\s*\/\s*(?:mono|stereo))?|(?:version|edit|mix)\s*\/\s*(?:mono|stereo)|\d{4})[)\]]$/i;
    var SUFFIX_WITH = /\s*[(\[](?:with|w\/)\s[^)\]]*[)\]]$/i;
    var SUFFIX_FROM = /\s*[(\[]from\b[^)\]]*[)\]]$/i;
    function stripSuffixes(s) {
        for (var i = 0; i < 3; i++) {
            var before = s;
            s = s.replace(SUFFIX_DASH, '').replace(SUFFIX_PAREN, '').replace(SUFFIX_WITH, '').replace(SUFFIX_FROM, '');
            if (s === before) break;
        }
        return s;
    }
    // feat表記。「feat.Kicell」のようにドット直後が詰まった形もある。語中のft(Kraft等)は取らない。
    var FEAT = /\s*(?:\(|\[)?\b(?:feat|ft)\b\.?\s*.*/i;
    function title(value) {
        var s = stripSuffixes(stripNotes(normalized(value)));
        return letters(s.replace(FEAT, '')
            .replace(/\b(official|music|video|audio|lyrics?)\b/gi, ''));
    }
    function artist(value) {
        return letters(stripNotes(normalized(value).replace(CREDITS, ''))
            .replace(/\s*-\s*topic$|vevo$|\s+official(?:\s+(?:channel|music))?$/i, ''));
    }
    function artistNames(track) {
        var list = [track.artist || ''];
        if (Array.isArray(track.artists)) track.artists.forEach(function (a) { list.push(typeof a === 'string' ? a : a.name || ''); });
        var names = [];
        list.forEach(function (a) { a.split(/,|、/).forEach(function (n) { n = artist(n); if (n && names.indexOf(n) < 0) names.push(n); }); });
        return names;
    }
    // 緩和判定用: アーティスト名を4字以上の語に切る(letters済みの連結名とは別に、生の名から出す)。
    function words4(value) {
        var out = [];
        String(value || '').replace(CREDITS, '').split(/[\s,、/|&]+/).forEach(function (w) {
            w = artist(w);
            if (w.length >= 4 && out.indexOf(w) < 0) out.push(w);
        });
        return out;
    }
    // 片側がラテン字だけでもう片側に非ラテン字があるとき、アーティスト名の照合そのものが
    // 不可能(Amatsuki / 天月-あまつき-、Odeya / עודיה)。題名・長さが先に通っている場合に限り
    // 別表記として扱う。
    function crossScript(a, b) {
        var lo = function (s) { return /^[a-z0-9]*$/.test(letters(s)); };
        return lo(a) !== lo(b);
    }
    // 非ラテン字(起源市場の文字)の有無。ギリシャ・キリル・アラビア等からCJK・ハングルまで。
    var NATIVE = /[\u0300-\u1fff\u3000-\u9fff\uf900-\ufaff\uac00-\ud7af]/;
    // 表記から言語を判定。アラビア文字はペルシャ語・ウルドゥー語の固有文字で分け、
    // デーヴァナーガリーはヒンディー語として扱う(マラーティー語等も同じ文字)。
    function languageOf(track) {
        var text = normalized((track.title || '') + ' ' + (track.artist || ''));
        return /[\u3040-\u30ff]/.test(text) ? 'ja' : /[\uac00-\ud7af]/.test(text) ? 'ko' :
            /[\u3400-\u9fff\uf900-\ufaff]/.test(text) ? 'zh' : /[\u0400-\u04ff]/.test(text) ? 'ru' :
            /[\u0370-\u03ff]/.test(text) ? 'el' : /[\u0590-\u05ff]/.test(text) ? 'he' :
            /[\u0530-\u058f]/.test(text) ? 'hy' :
            /[\u067e\u0686\u0698\u06af]/.test(text) ? 'fa' : /[\u0679\u0688\u0691\u06ba\u06be\u06d2]/.test(text) ? 'ur' :
            /[\u0600-\u06ff]/.test(text) ? 'ar' :
            /[\u0980-\u09ff]/.test(text) ? 'bn' : /[\u0a00-\u0a7f]/.test(text) ? 'pa' :
            /[\u0a80-\u0aff]/.test(text) ? 'gu' : /[\u0b80-\u0bff]/.test(text) ? 'ta' :
            /[\u0c00-\u0c7f]/.test(text) ? 'te' : /[\u0c80-\u0cff]/.test(text) ? 'kn' :
            /[\u0d00-\u0d7f]/.test(text) ? 'ml' : /[\u0900-\u097f]/.test(text) ? 'hi' :
            /[\u0e00-\u0e7f]/.test(text) ? 'th' : /[\u0e80-\u0eff]/.test(text) ? 'lo' :
            /[\u1780-\u17ff]/.test(text) ? 'km' : /[\u1000-\u109f]/.test(text) ? 'my' :
            /[\u10a0-\u10ff]/.test(text) ? 'ka' : /[\u1200-\u137f]/.test(text) ? 'am' : 'latin';
    }
    function languages(track) {
        var list = LANG[languageOf(track)], out = [];
        list.concat(['en']).forEach(function (l) { if (out.indexOf(l) < 0) out.push(l); });
        return out;
    }
    function queries(track) {
        var main = String(track.artist || '').split(',')[0].replace(CREDITS, '').trim();
        var name = String(track.title || '').trim();
        // 検索にも題名と同じ切断を入れる。出典括弧(From …)が入ると公式行より
        // 数字・記号だらけの別曲が上位に出る市場(テルグ・タミル等)がある。
        var bare = (stripSuffixes(stripNotes(name).replace(FEAT, '')).trim()) || name;
        var words = bare.replace(/[^a-zA-Z0-9\u00c0-\u024f\u0370-\u06ff\u0900-\u097f\u0980-\u09ff\u0a00-\u0a7f\u0a80-\u0aff\u0b00-\u0b7f\u0b80-\u0bff\u0c00-\u0c7f\u0c80-\u0cff\u0d00-\u0d7f\u0e00-\u0e7f\u0e80-\u0eff\u1000-\u109f\u10a0-\u10ff\u1200-\u137f\u1780-\u17ff\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af\s]/g, ' ').replace(/\s+/g, ' ').trim();
        var out = [];
        [name + ' ' + main, bare + ' ' + main, words + ' ' + main, bare].forEach(function (q) {
            q = q.trim(); if (q && out.indexOf(q) < 0) out.push(q);
        });
        // ISRC検索で公式曲に当たることは少ない。まず曲名ベースを出し切ってから出す(台帳の節約)。
        if (/^[a-z]{2}[a-z0-9]{3}[0-9]{7}$/i.test(track.isrc || '')) out.push(track.isrc);
        return out;
    }
    function similarity(a, b) {
        // 計算量はO(長さ²)。異常に長い入力でフック予算を食い尽くさないよう打ち切る。
        a = String(a).slice(0, 300); b = String(b).slice(0, 300);
        var row = [0], i, j;
        for (j = 1; j <= b.length; j++) row[j] = j;
        for (i = 0; i < a.length; i++) {
            var next = [i + 1];
            for (j = 0; j < b.length; j++) {
                next[j + 1] = Math.min(next[j] + 1, row[j + 1] + 1, row[j] + (a.charAt(i) === b.charAt(j) ? 0 : 1));
            }
            row = next;
        }
        return 1 - row[b.length] / Math.max(a.length, b.length, 1);
    }
    // 窓は本体のダウンロード確認と同じ。公式masterは映像分で少し長い/丸めで短いことがある。
    function matchContext(value) {
    var s=String(value||'').trim();
    var match=/\s*(?:[(（\[]\s*(original mix|album version|single version|original soundtrack|ost|opening(?: theme)?|ending(?: theme)?|主題歌|主题曲|主題曲|片[頭头]曲|片尾曲|オープニング(?:テーマ)?|エンディング(?:テーマ)?)\s*[)）\]]|\s+[-–—]\s+(original mix|album version|single version|original soundtrack|ost|opening(?: theme)?|ending(?: theme)?|主題歌|主题曲|主題曲|片[頭头]曲|片尾曲|オープニング(?:テーマ)?|エンディング(?:テーマ)?))\s*$/i.exec(s);
    var label=match?String(match[1]||match[2]).toLowerCase():'';
    return {title:match?s.slice(0,match.index).trim():s,role:/^(?:opening|片[頭头]曲|オープニング)/.test(label)?'opening':/^(?:ending|片尾曲|エンディング)/.test(label)?'ending':''};
  }
  function contextCompatible(a,b) {
    return !a.role||!b.role||a.role===b.role;
  }
  function matchDurationLimit(ms,verified,context) {
    if(!(ms>0))return 0;
    return verified?15000:context?Math.min(10000,Math.max(3000,ms*0.07)):Math.min(15000,Math.max(3000,ms*0.12));
  }
    function sameLength(seconds, track) {
        var ms=Number(track.durationMs),delta=Math.abs(Number(seconds)*1000-ms);
        return ms>0&&Number(seconds)>0&&delta<=matchDurationLimit(ms,false,false);
    }
    // 語順の違い(姓+名の順が入れ替わる等)を吸収する: ストア名(4字以上)の各文字が
    // 重複込みで相手にすべて含まれれば一致扱いにする。
    function contained(name, other) {
        if (name.length < 4) return false;
        var pool = other, i, at;
        for (i = 0; i < name.length; i++) {
            at = pool.indexOf(name.charAt(i));
            if (at < 0) return false;
            pool = pool.slice(0, at) + pool.slice(at + 1);
        }
        return true;
    }
    // Compare edition markers before any descriptive notes or suffixes are stripped.
    // The check is symmetric: a requested alternate recording cannot become the studio one.
    function recordingVersions(value) {
        var s = normalized(value), found = (s.match(VERSIONS) || []);
        var explicit = s.match(/\b(?:radio[\s_-]*edit|tv[\s_-]*size|extended|demo|re[\s_\u2010-\u2015_-]*record(?:ed|ing))\b/g) || [];
        var editions=s.match(/\b(?:single\s+version|(?:clean|censored|explicit|uncensored)\s+(?:version|edit|mix)|(?:original|alternate|alternative)\s+(?:take|mix|version)|(?:italian|english|spanish|french|german|japanese|korean|chinese|mandarin|cantonese|portuguese|russian|hindi|arabic)\s+(?:language\s+)?version)\b/g)||[];
        return found.concat(explicit,editions).map(function(v) {
            return v.replace(/[\s_\u2010-\u2015-]+/g, '');
        }).filter(function(v, i, all) { return all.indexOf(v) === i; }).sort().join(',');
    }
    function score(hit, track, looseArtist) {
        if (!(track.durationMs > 0) || !sameLength(hit.seconds, track)) {
            note('reject ' + hit.id + ': length ' + hit.seconds + 's vs track ' + Math.round(track.durationMs / 1000) + 's');
            return null;
        }
        // 版違いの語。live/cover等は拒否、リマスター表記は減点(公式masterの表記に
        // 付くことがあるため)。いずれもストアの曲名に同じ語を含む場合は対象外。
        var ownTitle = normalized(track.title);
        var ctxA=matchContext(track.title),ctxB=matchContext(hit.title);
        if (!contextCompatible(ctxA,ctxB)||recordingVersions(ctxA.title) !== recordingVersions(ctxB.title)) {
            note('reject ' + hit.id + ': recording version mismatch');
            return null;
        }
        var remasters = (normalized(hit.title).match(REMASTER) || []).filter(function (v) { return ownTitle.indexOf(v) < 0; }).length;
        // 公式タイトルはSpotifyの表記とずれる(翻訳・リマスター・歌手追加)。近い表記のみ通す。
        // 中国語はストア間の簡体/繁体の字形差があるため、閾値をさらに緩める。
        var wanted = title(ctxA.title), got = title(ctxB.title);
        if (!wanted || !got) return null;
        var zh = languageOf(track) === 'zh';
        var titleScore = similarity(got, wanted);
        // 公式側は曲名の前に転写(ラテン字)を付けたり、注記を残したりする。曲名が
        // そのまま含まれているなら一致とみなす(逆方向は短い別曲を拾う恐れがあるので見ない)。
        // CJKの2字題名も救う。公式行は転写接尾語を付けることがある(白日→白日(Hakujitsu))。
        var cjkTitle = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/.test(wanted);
        if (wanted.length >= (cjkTitle ? 2 : 3) && got.indexOf(wanted) >= 0) titleScore = Math.max(titleScore, 0.9);
        // 逆包含: ストアが転写や注記を後ろに付けた形(แพ้คําว่ารัก(Pae Kum Wah Ruk)、
        // Midnight Train 심야행)。ストア側に起源市場の文字があるときだけ許し、純ラテン字の
        // 市場では短い別曲を拾わないようにする(Love Story (Taylor's Version))。
        if (got.length >= (cjkTitle ? 3 : 5) && wanted.indexOf(got) === 0 && NATIVE.test(wanted)) titleScore = Math.max(titleScore, 0.9);
        var deltaMs=Math.abs(hit.seconds*1000-track.durationMs);
        var exactArtist=artistNames(track).some(function(n){return hit.artists.some(function(c){return artist(c)===n;});});
        var albumExact=!!track.album&&!!hit.album&&title(track.album)===title(hit.album);
        var titleFloor=exactArtist&&deltaMs<=3000&&(albumExact||zh)?0.75:0.85;
        if (titleScore < titleFloor) {
            note('reject ' + hit.id + ': title ' + titleScore.toFixed(2) + ' (' + got + ' vs ' + wanted + ')');
            return null;
        }
        
        var names = artistNames(track), channels = [];
        hit.artists.forEach(function (a) {
            // 「X feat. Y」は名前を分ける(候補の名前欄に参加アーティストが付くことがある)。
            String(a).split(/\s+[/|&]\s+|,|、|\s+(?:feat|ft)\.?\s*|\s*[(\[](?:feat|ft)\b\.?\s*[^)\]]*[)\]]/i).forEach(function (c) {
                c = artist(c);
                if (c && channels.indexOf(c) < 0) channels.push(c);
            });
        });
        if (myspoti.debug) note('score ' + hit.id + ': want[' + names.join('|') + '] got[' + channels.join('|') + ']');
        var artistScore = 0;
        names.forEach(function (n) {
            channels.forEach(function (c) {
                // 包含の最短長。漢字・かな・ハングルは2〜3字の名前が普通なので2字を許し、
                // ラテン字は誤一致(短い語の部分一致)を避けるため4字のまま。
                var min = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/.test(n) ? 2 : 4;
                var foreign = !/^[a-z0-9]*$/.test(n);
                var points = c === n ? 1.0 :
                    Math.min(c.length, n.length) >= min && (c.indexOf(n) >= 0 || n.indexOf(c) >= 0) ? 0.9 :
                    zh && similarity(c, n) >= 0.65 ? 0.9 :
                    contained(n, c) ? 0.9 :
                    n.length >= 3 && c.indexOf(n) >= 0 && NATIVE.test(c) ? 0.9 :
                    foreign && similarity(c, n) >= 0.85 ? 0.9 : 0;
                if (points > artistScore) artistScore = points;
            });
        });
        // 検索経路の緩和: 題名がほぼ一致(0.9以上)して長さも合うのに、芸名の文字種だけが違う
        // (Odeya / עודיה、Mayday / 五月天、藤井風 / Fujii Kaze)。カバーは題名に版違いの語が
        // 残るか芸名が同文字種なので、この条件では拾わない。
        if (artistScore === 0 && titleScore >= 0.9 &&
            crossScript((track.artist || '') + (track.artists || []).join(' '), (hit.artists || []).join(' '))) artistScore = 0.9;
        // アルバム突き合わせ専用の緩和: 4字以上の語を1つでも共有すれば別名(舞台名・旧芸名)と
        // みなす(Cass Elliot / Mama Cass)。別人のカバー(Connor Spiotto / Annapantsu)は語を
        // 共有しないので、これは弾かれたまま。
        if (looseArtist && artistScore === 0) {
            var shared = words4((track.artist || '') + (track.artists || []).join(' '));
            var mine = words4((hit.artists || []).join(' '));
            for (var si = 0; si < shared.length && artistScore === 0; si++) {
                if (mine.indexOf(shared[si]) >= 0) artistScore = 0.9;
            }
            if (artistScore === 0 && crossScript((track.artist || '') + (track.artists || []).join(' '), (hit.artists || []).join(' '))) artistScore = 0.9;
        }
        if (artistScore < 0.9) {
            note('reject ' + hit.id + ': artist ' + artistScore.toFixed(2));
            return null;
        }
        var timeScore = Math.max(0,1-deltaMs/Math.max(3000,matchDurationLimit(Number(track.durationMs),false,false)));
        // アルバム名の一致(spotDLと同じ発想: リマスター/ライブ盤は別アルバムに載る)。
        // 順位決め用で判定の門にはしない(±0.02、既存のしきい値は不変)。
        var albumBonus = 0;
        if (hit.album && track.album) {
            var wantAlbum = title(String(track.album).replace(/\s*-\s*(?:single|ep)\s*$/i, ''));
            var gotAlbum = title(String(hit.album).replace(/\s*-\s*(?:single|ep)\s*$/i, ''));
            if (wantAlbum && gotAlbum) {
                var albumScore = similarity(gotAlbum, wantAlbum);
                if (wantAlbum.length >= 4 && (gotAlbum.indexOf(wantAlbum) >= 0 || wantAlbum.indexOf(gotAlbum) >= 0)) albumScore = Math.max(albumScore, 0.9);
                albumBonus = Math.max(-0.02, Math.min(0.02, (albumScore - 0.6) * 0.05));
            }
        }
        var total = titleScore * 0.6 + artistScore * 0.25 + timeScore * 0.15 + albumBonus - remasters * 0.08;
        if (total < 0) total = 0;
        note('accept ' + hit.id + ': title ' + titleScore.toFixed(2) + ' artist ' + artistScore.toFixed(2) +
            (albumBonus ? ' album ' + (albumBonus >= 0 ? '+' : '') + albumBonus.toFixed(3) : '') +
            (remasters ? ' remaster -' + (remasters * 0.08).toFixed(2) : '') + ' total ' + total.toFixed(2));
        return total;
    }
    function parseSearch(data) {
        var found = {}, hits = [];
        function visit(node, depth) {
            if (!node || typeof node !== 'object' || depth > 14) return; // 深いネストの暴走止め
            var row = node.musicResponsiveListItemRenderer;
            if (row) {
                var columns = row.flexColumns || [];
                function runs(i) { return (((columns[i] || {}).musicResponsiveListItemFlexColumnRenderer || {}).text || {}).runs || []; }
                var first = runs(0)[0] || {};
                var watch = (first.navigationEndpoint || {}).watchEndpoint || {};
                var config = (watch.watchEndpointMusicSupportedConfigs || {}).watchEndpointMusicConfig || {};
                var id = (row.playlistItemData || {}).videoId || watch.videoId || '';
                var names = [], seconds = 0, album = '', albumId = '', meta = runs(1);
                meta.forEach(function (r) {
                    var browse = (r.navigationEndpoint || {}).browseEndpoint || {};
                    var type = ((browse.browseEndpointContextSupportedConfigs || {}).browseEndpointContextMusicConfig || {}).pageType;
                    if (type === 'MUSIC_PAGE_TYPE_ARTIST' && r.text) names.push(r.text);
                    if (type === 'MUSIC_PAGE_TYPE_ALBUM' && r.text) { album = r.text; albumId = browse.browseId || ''; }
                    if (/^\d{1,3}:\d{2}(?::\d{2})?$/.test(r.text || '')) seconds = r.text.split(':').reduce(function (n, s) { return n * 60 + Number(s); }, 0);
                });
                if (!names.length && meta[0] && !meta[0].navigationEndpoint && meta[0].text && !/[•:]/.test(meta[0].text)) names.push(meta[0].text);
                if (config.musicVideoType === 'MUSIC_VIDEO_TYPE_ATV' && /^[a-zA-Z0-9_-]{11}$/.test(id) && names.length && seconds > 0 && !found[id]) {
                    found[id] = true;
                    hits.push({ id: id, title: runs(0).map(function (r) { return r.text || ''; }).join(''), artists: names, seconds: seconds, album: album, albumId: albumId });
                }
            }
            Object.keys(node).forEach(function (key) { visit(node[key], depth + 1); });
        }
        visit(data, 0);
        return hits;
    }
    var BROWSE_URL = 'https://music.youtube.com/youtubei/v1/browse?prettyPrint=false';

    // アルバム名の比較用。版の注記(Deluxe Edition 等)は情報でない。
    function albumName(value) {
        var s = String(value || '').replace(/\s*-\s*(?:single|ep)\s*$/i, '')
            .replace(/[(\[][^)\]]*(?:deluxe|expanded|edition|remaster|anniversary|bonus|explicit|version)[^)\]]*[)\]]/gi, ' ');
        return title(s);
    }

    function parseAlbum(data, albumText) {
        var found = {}, list = [];
        function visit(node, depth) {
            if (!node || typeof node !== 'object' || depth > 14) return;
            var row = node.musicResponsiveListItemRenderer;
            if (row) {
                var columns = row.flexColumns || [];
                function runs(i) { return (((columns[i] || {}).musicResponsiveListItemFlexColumnRenderer || {}).text || {}).runs || []; }
                var first = runs(0)[0] || {};
                var watch = (first.navigationEndpoint || {}).watchEndpoint || {};
                var config = (watch.watchEndpointMusicSupportedConfigs || {}).watchEndpointMusicConfig || {};
                var id = (row.playlistItemData || {}).videoId || watch.videoId || '';
                var names = [], seconds = 0, meta = runs(1);
                meta.forEach(function (r) {
                    var browse = (r.navigationEndpoint || {}).browseEndpoint || {};
                    var type = ((browse.browseEndpointContextSupportedConfigs || {}).browseEndpointContextMusicConfig || {}).pageType;
                    if (type === 'MUSIC_PAGE_TYPE_ARTIST' && r.text) names.push(r.text);
                    if (/^\d{1,3}:\d{2}(?::\d{2})?$/.test(r.text || '')) seconds = r.text.split(':').reduce(function (n, s) { return n * 60 + Number(s); }, 0);
                });
                (row.fixedColumns || []).forEach(function (c) {
                    (((c.musicResponsiveListItemFixedColumnRenderer || {}).text || {}).runs || []).forEach(function (r) {
                        if (/^\d{1,3}:\d{2}(?::\d{2})?$/.test(r.text || '')) seconds = r.text.split(':').reduce(function (n, s) { return n * 60 + Number(s); }, 0);
                    });
                });
                // アルバム収録行は公式MV(OMV)に結び付けられることがある。題名・長さはアルバム側の
                // 収録情報で担保し、実際の音源の長さは取得時の検査(fileFor)が確認する。
                if ((config.musicVideoType === 'MUSIC_VIDEO_TYPE_ATV' || config.musicVideoType === 'MUSIC_VIDEO_TYPE_OMV') && /^[a-zA-Z0-9_-]{11}$/.test(id) && seconds > 0 && !found[id]) {
                    found[id] = true;
                    list.push({ id: id, title: runs(0).map(function (r) { return r.text || ''; }).join(''), artists: names, seconds: seconds, album: albumText });
                }
            }
            Object.keys(node).forEach(function (key) { visit(node[key], depth + 1); });
        }
        visit(data, 0);
        return list;
    }
    function json(url, body, headers, end) {
        var retried = false, backed = false;
        for (var attempt = 0; attempt < 8; attempt++) {
            var left = end - Date.now();
            if (left < 1200) throw new Error(BUDGET);
            try {
                var response = gpost(url, body, { headers: headers || {}, timeout: Math.min(left - 200, 7000) });
                if (response.ok) return response.json();
                // YouTube側の一時的な障害(5xx)のときだけ、予算内で1回出し直す。
                if (response.status >= 500 && !retried && left > 3000) {
                    retried = true;
                    sleep(600);
                    continue;
                }
                throw new Error('YouTube HTTP ' + response.status);
            } catch (e) {
                var message = String((e && e.message) || e);
                if (message.indexOf('requests in a minute') >= 0) {
                    // 本体の台帳は自分のものより先に満ちる。予算内で待ち、だめなら
                    // 「レート制限中」を投げて本体に再試行させる(見つからない誤登録を防ぐ)。
                    if (WAITED >= 13000 || end - Date.now() < 2500) {
                        throw rateLimitedError();
                    }
                    if (!NOTED) { NC_DEV_WRITE(T('rate-limited-log')); NOTED = true; }
                    sleep(Math.max(400, Math.min(1800, end - Date.now() - 2500)));
                    continue;
                }
                // 403はYouTube側の一時的なフラグのことも多い。1秒置いて同じ版で1回だけ
                // 出し直す(それでも403なら検索の予備版切替に任せる)。
                if (!backed && /HTTP 403/.test(message) && end - Date.now() > 4000) {
                    backed = true;
                    sleep(1000);
                    continue;
                }
                // 一時的なネットワークの揺らぎ(タイムアウト等)も予算内で1回だけ出し直す。
                if (!retried && end - Date.now() > 3500 && /timeout|timed\s*out|socket|network|econn|reset/i.test(message)) {
                    retried = true;
                    sleep(500);
                    continue;
                }
                throw e;
            }
        }
        throw new Error(T('search-no-answer'));
    }
    function search(query, language, end) {
        var key = language + ':' + query;
        if (cache[key] && Date.now() - cache[key].time < 300000) return cache[key].hits;
        function call() {
            return json(MUSIC, { context: { client: { clientName: 'WEB_REMIX', clientVersion: CLIENT_VERSIONS[CLIENT], hl: language, gl: REGION[language] || 'US' } },
                query: query, params: 'EgWKAQIIAWoKEAkQChAFEAMQBA%3D%3D' }, { Origin: 'https://music.youtube.com' }, end);
        }
        var result;
        try {
            result = call();
        } catch (e) {
            // 版が退役して拒否される(HTTP 400/403)ときだけ、予備の版に切り替えて1回出し直す。
            if (CLIENT + 1 < CLIENT_VERSIONS.length && /HTTP 40[03]/.test(String((e && e.message) || e))) {
                CLIENT++;
                cache = {};
                result = call();
            } else throw e;
        }
        if (result.error) throw new Error(T('search-refused'));
        var hits = parseSearch(result);
        note('search [' + query + '] / ' + language + ' -> ' + hits.length + ' official rows');
        if (!cache[key]) {
            var cachedKeys = Object.keys(cache);
            if (cachedKeys.length >= 32) {
                // Evict only the oldest search: a full wipe made the next calls all miss at once.
                var oldestKey = cachedKeys.reduce(function (a, b) { return (cache[a].time || 0) <= (cache[b].time || 0) ? a : b; });
                delete cache[oldestKey];
            }
        }
        cache[key] = { time: Date.now(), hits: hits };
        return hits;
    }
    function nonce(length) {
        var alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-', value = '';
        for (var i = 0; i < length; i++) value += alphabet.charAt(Math.floor(Math.random() * alphabet.length));
        return value;
    }
    function session(end) {
        // 1時間以内に取得したものは再利用する。落ちたら次の呼び出しで再取得する。
        if (SESSION && Date.now() - SESSION.time < 3600000) return SESSION.value;
        var client = { clientName: 'VISIONOS', clientVersion: '1.02', deviceMake: 'Apple', deviceModel: 'RealityDevice17,1',
            osName: 'visionOS', osVersion: '26.5.23O471', platform: 'MOBILE', hl: 'ja', gl: 'JP', utcOffsetMinutes: 540 };
        var headers = { 'User-Agent': AGENT, 'X-Goog-Api-Format-Version': '2' };
        var visitor = json(API + 'visitor_id?prettyPrint=false', { context: { client: client } }, headers, end);
        var value = (visitor.responseContext || {}).visitorData;
        if (typeof value !== 'string' || !value || value.length > 4096) throw new Error(T('session-failed'));
        client.visitorData = value;
        SESSION = { time: Date.now(), value: { client: client, headers: headers } };
        return SESSION.value;
    }
    // 範囲取得。googlevideoの302転送を追跡し、転送後のURLと応答を返す(206以外ならnull)。
    function probeRange(url, range, end) {
        for (var hop = 0; hop < 4; hop++) {
            if (end - Date.now() < 1200) return null;
            var probe = grequest({ url: url, method: 'GET', headers: { 'User-Agent': AGENT, Range: range },
                timeout: Math.min(5000, end - Date.now() - 200) });
            if (probe.status >= 300 && probe.status < 400 && /^https:\/\//.test(probe.headers['location'] || '')) { url = probe.headers['location']; continue; }
            return probe.status === 206 ? { probe: probe, url: url } : null;
        }
        return null;
    }

    // Select verified non-DRM AUDIO renditions of exactly this video.
    // Opus and AAC are returned together so the host opens the alternate
    // after an IO failure, with no second Kotlin resolver.
    function episodeIdentity(video, track) {
        var wanted=normalized(track.title||''),actual=normalized(video.title||'');
        if(!wanted||!actual)return false;
        var terms=wanted.split(/\s+/).filter(function(w) {
            return w.length>=3 && !/^(podcast|episodio|episode|ep|stagione|season|official|video)$/.test(w);
        });
        if(!terms.length)return wanted===actual;
        var hits=terms.filter(function(w) {
            return (' '+actual+' ').indexOf(' '+w+' ')>=0;
        }).length;
        return hits>=Math.max(1,Math.ceil(terms.length*0.7));
    }
    // Metadata-only choice: Opus at 96-128 or AAC at 128-160 kbps when available.
    // The existing URL probes still verify the selected rendition; never transcode.
    function rankAudioRenditions(formats,type,intelligentSaving) {
        var options=formats.filter(function(f){return f.format===type;});
        if(!intelligentSaving)return options.sort(function(a,b){return b.bitrate-a.bitrate;});
        var min=type==='opus'?96000:128000,max=type==='opus'?128000:160000;
        function tier(s){
            var bitrate=Number(s.bitrate);
            if(!isFinite(bitrate)||bitrate<=0)return 4;
            if(bitrate>=min&&bitrate<=max)return 0;
            if(bitrate>max&&bitrate<=192000)return 1;
            if(bitrate>192000)return 2;
            return 3;
        }
        return options.sort(function(a,b){
            var x=tier(a),y=tier(b);
            if(x!==y)return x-y;
            return x===0?b.bitrate-a.bitrate:a.bitrate-b.bitrate;
        });
    }
    // Two already-verified alternatives can differ in efficiency. Do not
    // blindly prefer Opus 64 over a valid AAC 128 just because Opus was
    // checked first; this ordering never triggers a new network request.
    function rankVerifiedAudio(verified, intelligentSaving) {
        if(!intelligentSaving)return verified;
        function tier(f) {
            var kbps=Number(f.nominalBitrate||0)/1000,opus=f.format==='opus';
            if(opus&&kbps>=96&&kbps<=128)return 0;
            if(!opus&&kbps>=128&&kbps<=160)return 1;
            if(opus&&kbps>128&&kbps<=192)return 2;
            if(!opus&&kbps>160&&kbps<=192)return 3;
            if(opus&&kbps>192)return 4;
            if(!opus&&kbps>192)return 5;
            return 6;
        }
        return verified.sort(function(a,b){
            var ta=tier(a),tb=tier(b);
            if(ta!==tb)return ta-tb;
            return Number(a.nominalBitrate||0)-Number(b.nominalBitrate||0);
        });
    }
    // HTTP field names are case-insensitive; byte bounds and total still must agree.
    function validAudioRange(probe,first,last,size,type) {
        if(!probe||Number(probe.status)!==206)return false;
        var headers=probe.headers||{},range='',mime='';
        Object.keys(headers).forEach(function(k){
            var name=k.toLowerCase();
            if(name==='content-range')range=String(headers[k]||'');
            if(name==='content-type')mime=String(headers[k]||'').trim().toLowerCase();
        });
        var parsed=/^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(range.trim());
        if(!parsed||Number(parsed[1])!==first||Number(parsed[2])!==last||Number(parsed[3])!==size)return false;
        // A generic or omitted tail MIME is not evidence against a validated audio head.
        if(first!==0&&(!mime||/^application\/octet-stream(?:\s*;|$)/.test(mime)))return true;
        return type==='opus'?/^audio\/webm(?:\s*;|$)/.test(mime):/^audio\/(?:mp4|x-m4a)(?:\s*;|$)/.test(mime);
    }
    // B107: autonomous video catalogue identity, independent from Tigro; clear audio validation.
    function videoIdentity(row,track,diagnostic) {
        // B107 YTV identity recovery: presentation metadata is not a recording edition.
        function fail(reason){if(diagnostic)diagnostic.reason=reason;return false;}
        if(!row||!track||!/^[A-Za-z0-9_-]{11}$/.test(String(row.id||'')))return fail('id');
        var names=artistNames(track),who=artist(row.artist),expected=Number(track.durationMs),actual=Number(row.seconds)*1000;
        if(!names.length||!who)return fail('artist-missing');
        var officialAlias=row.verified===true&&names.some(function(n){return who===n+'official'||who===n+'officialmusic'||who===n+'officialchannel';});
        var directArtist=names.indexOf(who)>=0||officialAlias;
        if(!(expected>0)||!(actual>0))return fail('duration-missing');
        var raw=normalized(row.title),wanted=normalized(track.title),delta=Math.abs(actual-expected);
        // Autonomous YTV: symmetric 15-second window; title and edition remain checked.
        var durationLimit=Math.min(15000,matchDurationLimit(expected,row.verified===true,false));
        if(diagnostic){diagnostic.deltaMs=Math.round(delta);diagnostic.artistExact=directArtist;diagnostic.thresholdMs=durationLimit;}
        if(delta>durationLimit)return fail('duration');
        if(!letters(wanted))return fail('title-missing');
        var bestTitleScore=0;
        function same(a,b){
            var ca=matchContext(a),cb=matchContext(b);
            if(!contextCompatible(ca,cb)||recordingVersions(ca.title)!==recordingVersions(cb.title))return false;
            var x=letters(stripNotes(ca.title)),y=letters(stripNotes(cb.title));
            if(!x||!y)return false;
            var sim=x===y?1:similarity(x,y);
            if(sim<1&&(!directArtist||x.length<5||y.length<5||sim<0.75))return false;
            bestTitleScore=Math.max(bestTitleScore,sim);return true;
        }
        function neutral(s){
            // Remove only presentation labels and explicit neutral remaster markers,
            // never live, cover, acoustic, remix, edit, or alternate language.
            var label='(?:(?:testo\\s*/\\s*lyrics|lyrics\\s*/\\s*testo|testo|lyrics)|official\\s+(?:(?:music|visual)\\s+)?(?:audio|video)|visual\\s+video|(?:official\\s+)?lyric(?:s)?\\s+video|(?:official\\s+)?visuali[sz]er|official\\s+lyrics?|music\\s+video|official\\s+mv|(?:video|audio)\\s+ufficiale|official\\s+(?:visual\\s+|music\\s+)?(?:video|audio)\\s+(?:hd|4k)|hd|4k|hd\\s+remaster(?:ed)?|(?:\\d{4}\\s+)?remaster(?:ed)?(?:\\s+\\d{4})?)';
            for(var j=0;j<3;j++){
                var before=s;
                s=s.replace(new RegExp('\\s*[(\\[]\\s*'+label+'\\s*[)\\]]\\s*$','i'),'')
                    .replace(new RegExp('(?:\\s+[-–—|:]\\s*|\\s+)'+label+'\\s*$','i'),'').trim();
                if(before===s)break;
            }
            return s;
        }
        // A trailer/teaser/reaction is not the requested recording, even at
        // exactly the same length. Restrict the rule to presentation markers
        // so a genuine song named "Trailer" is not categorically excluded.
        function auxiliary(s){
            return /(?:^|[(\[]\s*|\s+[-–—|:]\s*|\s+)(?:(?:official|album|music|video)\s+)?(?:trailer|teaser|making[\s-]+of|reaction|behind[\s-]+the[\s-]+scenes)(?:\s+(?:video|clip|official))?\s*[)\]]?\s*$/i.test(neutral(s));
        }
        if(auxiliary(raw)&&!auxiliary(wanted))return fail('non-music-presentation');
        function credit(s){return names.indexOf(artist(s))>=0;}
        // YouTube's uploader is a channel, not necessarily the recording artist.
        // Permit a verified publisher with an explicit, exact artist credit in the
        // title; never infer the artist from the search query or title alone.
        var cleanCredit=neutral(raw),creditedTitle=[];
        [raw,cleanCredit].forEach(function(s){
            var front=/^(.+?)\s*[-–—|:]\s*(.+)$/.exec(s);
            var back=/^(.+)\s*[-–—|:]\s*(.+)$/.exec(s);
            if(front&&credit(front[1]))creditedTitle.push(front[2]);
            if(back&&credit(back[2]))creditedTitle.push(back[1]);
        });
        var publisherCredit=names.length===1&&row.verified===true&&
            /(?:\brecords\b|\brecordings\b|\bmusic\b|\bentertainment\b|\blabel\b|\bvevo\b)/i.test(String(row.artist||''))&&
            creditedTitle.some(function(s){return same(s,wanted)||same(neutral(s),neutral(wanted));});
        // 5.2.1: a lyrics upload is a weak, last-ranked candidate, not a verified artist.
        // Require an explicit artist credit, exact normalized title, studio edition and <=1s delta.
        var lyricsCredit=names.length===1&&row.verified!==true&&delta<=1000&&
            /[(\[]\s*(?:testo\s*\/\s*lyrics|lyrics\s*\/\s*testo|testo|lyrics|lyrics?\s+video)\s*[)\]]\s*$/i.test(raw)&&
            !recordingVersions(wanted)&&creditedTitle.some(function(s){
                var cleanTitle=neutral(s);
                return letters(cleanTitle)===letters(wanted)&&same(cleanTitle,wanted);
            });
        if(!directArtist&&!publisherCredit&&!lyricsCredit)return fail('artist');
        // Exact titles always outrank fuzzy titles; duration and channel evidence break ties.
        var options=[raw],split=/^(.+?)\s*[-–—|:]\s*(.+)$/.exec(raw);
        if(split&&credit(split[1]))options.push(split[2]);
        if(split&&credit(split[2]))options.push(split[1]);
        // Handle a title with multiple dashes: only the exact terminal artist
        // credit can be removed, not an edition segment.
        var last=/^(.+)\s*[-–—|:]\s*(.+)$/.exec(raw);
        if(last&&credit(last[2]))options.push(last[1]);
        options=options.concat(creditedTitle);
        var clean=neutral(raw);
        if(clean!==raw){options.push(clean);var trailing=/^(.+)\s*[-–—|:]\s*(.+)$/.exec(clean);if(trailing&&credit(trailing[2]))options.push(trailing[1]);}
        // Missing secondary credits are not a conflicting credit. Only an
        // exact primary-artist official/Topic upload with <=1s drift may use
        // the missing-credit rescue; never fuzzy title or alternate edition.
        var missingCollaboration=false;
        if(names.length>1){
            var evidence=[who],conflict=false;
            function addCredits(v){
                String(v||'').split(/\s+(?:&|and|feat\.?|ft\.?)\s+|,|、/i).forEach(function(n){
                    var name=artist(n);if(!name)return;
                    if(names.indexOf(name)<0)conflict=true;
                    else if(evidence.indexOf(name)<0)evidence.push(name);
                });
            }
            [String(row.artist||''),frontCredit(raw),frontCredit(clean)].forEach(addCredits);
            function featureSuffix(v){
                var m=/\s*[(\[]\s*(?:feat\.?|ft\.?|featuring)\s+([^()\[\]]+)\s*[)\]]\s*$/i.exec(v);
                return m?{title:v.slice(0,m.index).trim(),credits:m[1]}:{title:v,credits:''};
            }
            var candidateCredit=featureSuffix(clean);
            if(candidateCredit.credits)addCredits(candidateCredit.credits);
            if(conflict)return fail('collaboration');
            if(!names.every(function(n){return evidence.indexOf(n)>=0;})){
                var primary=artist(track.artist),topic=/\s*-\s*topic$/i.test(String(row.artist||''));
                if(!primary||who!==primary||!(row.verified===true||topic)||delta>1000)return fail('collaboration');
                var wantedCredit=featureSuffix(wanted);
                var validWanted=!wantedCredit.credits||wantedCredit.credits.split(/\s+(?:&|and)\s+|,|、/i).every(function(n){return names.indexOf(artist(n))>=0;});
                if(!validWanted)return fail('collaboration');
                var exact=options.some(function(v){
                    var candidate=featureSuffix(neutral(v));
                    return letters(candidate.title)===letters(wantedCredit.title)&&
                        recordingVersions(candidate.title)===recordingVersions(wantedCredit.title)&&
                        same(candidate.title,wantedCredit.title);
                });
                if(!exact)return fail('collaboration');
                missingCollaboration=true;
            }
        }
        function frontCredit(v){var m=/^(.+?)\s*[-–—|:]\s*(.+)$/.exec(v);return m&&credit(m[1])?m[1]:'';}
        var admitted=false;
        bestTitleScore=0;
        for(var i=0;i<options.length;i++){
            if(same(options[i],wanted))admitted=true;
            if(same(neutral(options[i]),neutral(wanted)))admitted=true;
        }
        if(missingCollaboration){admitted=true;bestTitleScore=1;}
        if(!admitted)return fail('title-edition');
        if(diagnostic){diagnostic.score=bestTitleScore;diagnostic.rank=Math.round(bestTitleScore*100000)+(directArtist?100:0)+(row.verified===true?10:0)-(lyricsCredit&&!directArtist?1000:0)-(missingCollaboration?500:0)-delta/15000;}
        return true;
    }
    function resolveVideo(track,budgetMs,smart,diagnostics) {
        function trace(message){try{myspoti.log('[YT-VIDEO] '+message);}catch(ignored){}}
        if(!track||track.ahead===true||track._nalivyLowCost===true||track._nalivyYtmExactOnly===true||
           /^ytmusic:episode:/.test(String(track.uri||''))||budgetMs<4400||
           !myspoti.features||myspoti.features.indexOf('sources.video.metadata')<0||
           !myspoti.sources||typeof myspoti.sources.videoMetadata!=='function'){trace('stage=admission result=skipped');return null;}
        var end=Date.now()+Math.min(20000,budgetMs),query=(String(track.artist||'')+' '+String(track.title||'')).trim();
        if(!query||query.length>240||!artistNames(track).length||!(Number(track.durationMs)>0)){trace('stage=admission result=unsupported-metadata');return null;}
        var phase='metadata',accepted=0,duplicates=0,rejected=0,attempted=0,nativeAttempts=0;
        var tried=track._nalivyYtmTriedIds||[],sessionInfo=null,reasons={},scanned={},alternateUsed=false;
        var queue=[],nativeAvailable=myspoti.features.indexOf('sources.video.audio')>=0,streamQueue=[],nearest=[],detailSeen={};
        function shortText(value,max){return String(value||'').replace(/[\x00-\x1f\x7f]/g,' ').replace(/https?:\/\/\S+/gi,'[url]').slice(0,max);}
        function collect(rows){
            if(!Array.isArray(rows))return;
            rows.slice(0,12).forEach(function(row){
                var diag={};
                if(!videoIdentity(row,track,diag)){rejected++;reasons[diag.reason]=(reasons[diag.reason]||0)+1;
                    if(typeof diag.deltaMs==='number'&&isFinite(diag.deltaMs)){
                        if(!detailSeen[row.id]){
                            detailSeen[row.id]=true;
                            nearest.push({title:shortText(row.title,100),channel:shortText(row.artist,80),duration_ms:Number(row.seconds)*1000,reason:diag.reason,delta_ms:diag.deltaMs,threshold_ms:diag.thresholdMs,artist_exact:diag.artistExact===true,verified:row.verified===true});
                            // Diagnostics only: retain direct artist evidence before duration proximity.
                            nearest.sort(function(a,b){return Number(b.artist_exact)-Number(a.artist_exact)||a.delta_ms-b.delta_ms;});if(nearest.length>3)nearest.pop();
                        }
                    }return;}
                if(scanned[row.id]){duplicates++;return;}
                scanned[row.id]=true;accepted++;
                if(tried.indexOf(row.id)>=0||row.id===track._nalivyFailedYtmId){duplicates++;return;}
                queue.push({row:row,rank:diag.rank||0,topic:/\s*-\s*topic$/i.test(String(row.artist||''))&&diag.artistExact===true?1:0,delta:Math.abs(Number(row.seconds)*1000-Number(track.durationMs))});
            });
            queue.sort(function(a,b){return b.rank-a.rank||b.topic-a.topic||a.delta-b.delta;});
        }
        function alternate(){
            if(alternateUsed||end-Date.now()<5200)return false;
            alternateUsed=true;
            var alt=(String(track.title||'')+' '+String(track.artist||'')+' official audio').trim();
            if(alt===query||alt.length>240)return false;
            try{
                var more=myspoti.sources.videoMetadata(alt,Math.min(1000,end-Date.now()-4400));
                if(Array.isArray(more)){trace('stage=metadata result=alternate candidates='+more.slice(0,12).length);collect(more);}
            }catch(ignored){trace('stage=metadata result=alternate-inconclusive');}
            return queue.length>0;
        }
        function native(row,attemptEnd){
            nativeAttempts++;attempted++;phase='newpipe';
            var audio=null;
            try{audio=resolveNewPipeAudio(row,track,attemptEnd,smart);}catch(ignored){}
            trace('stage=newpipe result='+(audio?'descriptor codec='+audio.codec:'unconfirmed'));
            return audio;
        }
        try{
            var rows=myspoti.sources.videoMetadata(query,Math.min(1800,end-Date.now()-2800));
            if(!Array.isArray(rows)){trace('stage=metadata result=inconclusive');rows=[];}
            trace('stage=metadata result='+(rows.length?'response':'empty')+' candidates='+Math.min(12,rows.length));
            collect(rows);
            if(!queue.length)alternate();
            while(end-Date.now()>2500){
                if(!queue.length&&attempted)alternate();
                if(!queue.length&&!streamQueue.length)break;
                var row=queue.length?queue.shift().row:streamQueue.shift();
                if(nativeAvailable&&nativeAttempts<2&&end-Date.now()>=4100){
                    var nativeEnd=end;
                    // When another candidate is ready, leave room for a second
                    // native attempt rather than consuming the entire window.
                    if(queue.length&&nativeAttempts===0&&end-Date.now()>=9000)
                        nativeEnd=Math.min(end,Date.now()+Math.min(8500,Math.max(4500,end-Date.now()-4500)));
                    var nativeAudio=native(row,nativeEnd);
                    if(nativeAudio)return nativeAudio;
                    if(end-Date.now()>=4100&&nativeAttempts<2&&(queue.length||alternate())){streamQueue.push(row);continue;}
                }
                if(end-Date.now()<=2500)break;
                try{
                    phase='session';
                    if(!sessionInfo)sessionInfo=session(end);
                    phase='stream';attempted++;
                    var file=fileFor(row,track,end,sessionInfo,false,smart,true);
                    var audio=toAudio(file,track);
                    if(!audio){trace('stage=stream result=unconfirmed');continue;}
                    function label(a){a.source='YouTube · '+(a.codec==='opus'?'Opus':'AAC')+' · Nalivy';}
                    label(audio);(audio._nalivyAlternates||[]).forEach(label);
                    trace('stage=stream result=descriptor codec='+audio.codec);
                    return audio;
                }catch(ignored){trace('stage='+phase+' result=inconclusive');}
            }
            trace('stage=selection result='+(end-Date.now()<=2500?'budget':attempted?'stream-unconfirmed':accepted?'duplicate':'identity-rejected')+
                ' accepted='+accepted+' rejected='+rejected+' duplicates='+duplicates+' attempted='+attempted+' reasons='+JSON.stringify(reasons)+' expected_ms='+Number(track.durationMs));
            if(nearest.length)trace('stage=match-detail '+JSON.stringify({requested:{title:shortText(track.title,100),artist:shortText(track.artist,80),duration_ms:Number(track.durationMs)},nearest:nearest}));
            if(diagnostics)diagnostics.reason=end-Date.now()<=2500?'TIME_BUDGET':attempted?'YTV_STREAM_UNCONFIRMED':accepted?'YTV_DUPLICATE':rejected?'YTV_IDENTITY_REJECTED':'YTV_NO_RESULTS';
        }catch(ignored){trace('stage='+phase+' result=inconclusive');}
        return null;
    }
    // The native component exposes candidates only; Aura admits and ranks them.
    function newPipeMediaUrl(url) {
        return /^https:\/\/[a-z0-9.-]+\.googlevideo\.com\/videoplayback\?/i.test(String(url||'')) &&
            String(url).length<=8192 && !/[\s\\]/.test(String(url));
    }
    // Request-local diagnostics; never log signed URLs or exception text.
    function exactVideoFailure(diag,reason,retryable){
        if(!diag||diag.blockRetry)return;
        diag.reason=reason;diag.retryable=retryable===true;
        if(!retryable)diag.blockRetry=true;
    }
    function newPipeRange(url,range,end,diagnostic) {
        // Do not follow a redirect outside the original clear media CDN.
        for(var hop=0;hop<3&&end-Date.now()>=1200;hop++){
            if(!newPipeMediaUrl(url)){exactVideoFailure(diagnostic,'invalid-media-url',false);return null;}
            var probe=grequest({url:url,method:'GET',headers:{'User-Agent':AGENT,Range:range},
                timeout:Math.min(2200,end-Date.now()-200)});
            if(!probe){exactVideoFailure(diagnostic,'range-no-response',true);return null;}
            if(probe.status===206)return {probe:probe,url:url};
            if(probe.status<300||probe.status>=400){
                var code=Number(probe.status)||0;
                exactVideoFailure(diagnostic,'range-http-'+code,code===0||code===408||code===500||code===502||code===503||code===504);
                return null;
            }
            var headers=probe.headers||{},location='';
            Object.keys(headers).forEach(function(k){if(k.toLowerCase()==='location')location=String(headers[k]);});
            url=location;
        }
        return null;
    }
    function newPipeExactIdentity(row,track) {
        var id=/^(?:ytmusic:(track|episode)|youtube:(video)):([A-Za-z0-9_-]{11})$/.exec(String(track&&track.uri||''));
        if(id)id=[id[0],id[1]||id[2],id[3]];
        if(!id||!row||row.id!==id[2]||!(Number(row.seconds)>0))return false;
        var expected=Number(track.durationMs)||0,actual=Number(row.seconds)*1000;
        return !expected||Math.abs(actual-expected)<=(id[1]==='episode'?Math.max(30000,expected*0.025):3000);
    }
    function resolveNewPipeAudio(row,track,end,smart,exactId,diagnostic) {
        if(!myspoti.features||myspoti.features.indexOf('sources.video.audio')<0||
           !myspoti.sources||typeof myspoti.sources.videoAudio!=='function'||
           !track||track.ahead===true||track._nalivyLowCost===true||
           (exactId?(!/^(?:ytmusic:(?:track|episode)|youtube:video):[A-Za-z0-9_-]{11}$/.test(String(track.uri||''))||
             String(track.uri).split(':')[2]!==row.id):!videoIdentity(row,track))||end-Date.now()<4100){exactVideoFailure(diagnostic,'admission-or-budget',false);return null;}
        try{
            var rows=myspoti.sources.videoAudio(row.id,Math.min(3500,end-Date.now()-2700));
            if(!Array.isArray(rows)||!rows.length){exactVideoFailure(diagnostic,'native-unconfirmed',true);return null;}
            var candidates=rows.slice(0,6).filter(function(c){
                return c.id===row.id&&(exactId?newPipeExactIdentity(c,track):videoIdentity(c,track))&&/^(opus|m4a)$/.test(c.format)&&newPipeMediaUrl(c.url);
            }).map(function(c){return {format:c.format,url:c.url,nominalBitrate:Number(c.nominalBitrate)||0,durationMs:Number(c.seconds)*1000};});
            if(!candidates.length){exactVideoFailure(diagnostic,'identity-or-format-rejected',false);return null;}
            rankVerifiedAudio(candidates,!!smart);
            for(var i=0;i<candidates.length&&end-Date.now()>2400;i++){
                var c=candidates[i],h=newPipeRange(c.url,'bytes=0-511',end-1400,diagnostic);
                if(!h)continue;
                var headers=h.probe.headers||{},range='';
                Object.keys(headers).forEach(function(k){if(k.toLowerCase()==='content-range')range=String(headers[k]);});
                var parsed=/^bytes\s+0-511\/(\d+)$/i.exec(range.trim()),size=parsed?Number(parsed[1]):0;
                if(size<10000||size>=MAX_SIZE||!validAudioRange(h.probe,0,511,size,c.format)){exactVideoFailure(diagnostic,'head-validation-rejected',false);continue;}
                var tail=newPipeRange(h.url,'bytes='+(size-512)+'-'+(size-1),end,diagnostic);
                if(!tail)continue;
                if(Date.now()>=end||!validAudioRange(tail.probe,size-512,size-1,size,c.format)){exactVideoFailure(diagnostic,'tail-validation-or-budget',false);continue;}
                var audio=toAudio({url:tail.url,format:c.format,headers:{'User-Agent':AGENT},
                    nominalBitrate:c.nominalBitrate,ytmVideoId:row.id,durationMs:c.durationMs},track);
                if(audio){audio.source='YouTube · '+(audio.codec==='opus'?'Opus':'AAC')+' · NewPipe';return audio;}
            }
        }catch(e){
            if(diagnostic){
                var kind=String(e&&e.name||'')+' '+String(e&&e.message||'').slice(0,160);
                var permanent=/cancel|interrupt|budget|denied|forbidden|unauthori[sz]ed|rate.limit|\b(?:401|403|429|451)\b/i.test(kind);
                exactVideoFailure(diagnostic,permanent?'cancelled-or-restricted':'transport-exception',!permanent);
            }
        }
        if(diagnostic&&!diagnostic.reason)exactVideoFailure(diagnostic,'range-or-budget-unconfirmed',false);
        return null;
    }
    function fileFor(hit, track, end, currentSession, exactCatalogId, intelligentSaving, videoRecovery) {
        // Request-local ID evidence avoids retrying the same video across catalogues.
        var triedIds=track._nalivyYtmTriedIds||(track._nalivyYtmTriedIds=[]);
        if(triedIds.length<24&&triedIds.indexOf(hit.id)<0)triedIds.push(hit.id);
        var cpn=nonce(16);
        var result=json(API+'player?prettyPrint=false&id='+hit.id+'&t='+nonce(12),
            {context:{client:currentSession.client},videoId:hit.id,cpn:cpn,
            contentCheckOk:true,racyCheckOk:true},currentSession.headers,end);
        var state=result.playabilityStatus||{},details=result.videoDetails||{};
        if(state.status!=='OK'||details.videoId!==hit.id||details.isLiveContent||
            !(Number(details.lengthSeconds)>0))return null;
        if(videoRecovery===true&&!videoIdentity({id:details.videoId,title:details.title,
            artist:details.author,seconds:details.lengthSeconds,verified:hit.verified===true},track))return null;
        var podcast=/^ytmusic:episode:/.test(String(track.uri||''));
        if(podcast){
            // A verified YTM video ID is stronger than a localized/edited title.
            // The player response's videoDetails.videoId must equal the requested
            // ID (enforced above). Search-matched podcast candidates still need
            // the title guard; real episode URLs must never be fuzzy-replaced.
            if(!exactCatalogId && !episodeIdentity(details,track))return null;
            if(Number(track.durationMs)>0&&
                Math.abs(Number(details.lengthSeconds)*1000-Number(track.durationMs))>
                    Math.max(30000,Number(track.durationMs)*0.025))return null;
        } else if(!exactCatalogId && !videoRecovery && !sameLength(Number(details.lengthSeconds),track))return null;
        var formats=((result.streamingData||{}).adaptiveFormats||[]).map(function(s){
            var mime=String(s.mimeType||'');
            var fmt=/^audio\/webm\s*;.*opus/i.test(mime)?'opus':
                /^audio\/mp4\s*;.*mp4a\./i.test(mime)?'m4a':null;
            if(!fmt||(s.drmFamilies&&s.drmFamilies.length)||s.signatureCipher||s.cipher||
                !/^https:\/\/[^/?#@\\]+\.googlevideo\.com\/videoplayback\?/i.test(s.url||'')||
                Number(s.contentLength)<10000||Number(s.contentLength)>=MAX_SIZE||
                (s.audioTrack&&s.audioTrack.audioIsDefault===false))return null;
            return {format:fmt,url:s.url,size:Number(s.contentLength),
                bitrate:Number(s.averageBitrate||s.bitrate||0)};
        }).filter(Boolean);
        var verified=[],saving=!!intelligentSaving && !podcast;
        var groups=['opus','m4a'].map(function(type){return rankAudioRenditions(formats,type,saving);}).filter(function(group){return group.length;});
        // Rank the first available rendition of each codec before spending HTTP time.
        // Keep both codec families eligible and retain verified alternatives.
        if(saving)groups.sort(function(a,b){
            var aa={format:a[0].format,nominalBitrate:a[0].bitrate},bb={format:b[0].format,nominalBitrate:b[0].bitrate};
            return rankVerifiedAudio([aa,bb],true)[0]===aa?-1:1;
        });
        var checked={};
        for(var round=0;round<Math.max.apply(Math,[0].concat(groups.map(function(g){return g.length;})));round++){
            for(var gi=0;gi<groups.length;gi++){
                var options=groups[gi],type=options[0].format,s=options[round];
                if(!s||checked[type]||end-Date.now()<=2000)continue;
                // Preserve a genuine second-codec opportunity when the first probe stalls.
                var other=groups.some(function(g){return g[0].format!==type&&!checked[g[0].format]&&g.length>round;});
                var probeEnd=other&&end-Date.now()>=4600?Math.min(end,Date.now()+Math.max(2200,Math.floor((end-Date.now())/2))):end;
                var url=s.url+'&cpn='+encodeURIComponent(cpn);
                try {
                    var h=probeRange(url,'bytes=0-511',probeEnd);
                    if(!h||!validAudioRange(h.probe,0,511,s.size,type))continue;
                    // Head alone does not prove seekability; keep the end-range check.
                    var t=probeRange(h.url,'bytes='+(s.size-512)+'-'+(s.size-1),probeEnd);
                    if(!t||!validAudioRange(t.probe,s.size-512,s.size-1,s.size,type))continue;
                    verified.push({url:h.url,format:type,headers:{'User-Agent':AGENT},
                        sizeHint:s.size,durationMs:Number(details.lengthSeconds)*1000,
                        nominalBitrate:Number(s.bitrate)||0});
                    checked[type]=true;
                }catch(err){NC_DEV_WRITE('[YTM audio] range verification failed');}
            }
            if(verified.length&&end-Date.now()<=2000)break;
        }
        if(!verified.length)return null;
        rankVerifiedAudio(verified,!!intelligentSaving && !podcast);
        var best=verified[0];
        verified.forEach(function(f){f.ytmVideoId=hit.id;});
        if(verified.length>1)best._nalivyAlternates=verified.slice(1,2);
        return best;
    }
    function resolveTrack(track, budgetMs, intelligentSaving) {
        if (!track || !track.title || !artistNames(track).length || !(track.durationMs > 0)) return [];
        WAITED = 0; NOTED = false;
        var end = Date.now() + (budgetMs || 8000), list = queries(track), tried = {}, currentSession = null;
        if(track._nalivyRefresh===true&&/^[A-Za-z0-9_-]{11}$/.test(String(track._nalivyFailedYtmId||'')))tried[track._nalivyFailedYtmId]=true;
        // 予算を使い切って全候補を見切れていない(見つからないと誤登録しないための目印)。
        var outOfTime = false;
        // アルバム突き合わせ(ランキングに乗らない公式曲のための第2の網)。公式アルバムの
        // 収録行から、題名・長さ・アルバム名で探す。アーティストは別名を緩和する(上の語の共有)。
        function tryAlbum() {
            var wantAlbum = albumName(track.album);
            if (!wantAlbum || wantAlbum.length < 4) return null;
            var main = String(track.artist || '').split(',')[0].replace(CREDITS, '').trim();
            var seenAlbum = {}, rank = [];
            [track.album + ' ' + main, track.album].forEach(function (query) {
                if (outOfTime || end - Date.now() < 4500) return;
                var langs = languages(track);
                for (var l = 0; l < langs.length && end - Date.now() > 4500; l++) {
                    try {
                        search(query, langs[l], end).forEach(function (hit) {
                            if (!hit.albumId || seenAlbum[hit.albumId]) return;
                            var gotAlbum = albumName(hit.album), s = similarity(gotAlbum, wantAlbum);
                            if (wantAlbum.length >= 4 && (gotAlbum.indexOf(wantAlbum) >= 0 || wantAlbum.indexOf(gotAlbum) >= 0)) s = Math.max(s, 0.9);
                            if (s >= 0.8) { seenAlbum[hit.albumId] = true; rank.push({ id: hit.albumId, s: s, album: hit.album }); }
                            // ストアと公式で載っているアルバムが違うことがある(ストアはシングル、公式は
                            // アルバム収録)。題名と長さが一致してアーティスト照合が文字種の壁で不可能な
                            // 行は、その行のアルバム自身を開いて確かめる(2枠の後順)。
                            var tw = title(track.title), gw = title(hit.title);
                            if (tw && gw && (gw === tw || (tw.length >= 2 && gw.indexOf(tw) >= 0)) && sameLength(hit.seconds, track)
                                && crossScript((track.artist || '') + (track.artists || []).join(' '), (hit.artists || []).join(' '))) {
                                seenAlbum[hit.albumId] = true;
                                rank.push({ id: hit.albumId, s: 0.8, album: hit.album });
                            }
                        });
                    } catch (e) {
                        if (e.rateLimited || e.message === BUDGET) throw e;
                        NC_DEV_WRITE(TF('hook-failed', scrub(e.message || e)));
                    }
                }
            });
            rank.sort(function (a, b) { return b.s - a.s; });
            for (var a = 0; a < rank.length && a < 2 && end - Date.now() > 3000; a++) {
                var rows = parseAlbum(json(BROWSE_URL, { context: { client: { clientName: 'WEB_REMIX', clientVersion: CLIENT_VERSIONS[CLIENT], hl: 'en', gl: 'US' } }, browseId: rank[a].id }, { Origin: 'https://music.youtube.com' }, end), rank[a].album);
                for (var h = 0; h < rows.length && end - Date.now() > 2000; h++) {
                    var hit = rows[h];
                    if (tried[hit.id]) continue;
                    if (score(hit, track, true) === null) continue;
                    tried[hit.id] = true;
                    if (!currentSession) currentSession = session(end);
                    var file = fileFor(hit, track, end, currentSession, false, intelligentSaving);
                    if (file) return file;
                }
            }
            return null;
        }
        // ランキングは同一リクエストでも揺れる。1巡目の後、アルバムの網と2巡目を予算が許す限り回す。
        try {
            for (var pass = 0; pass < 2; pass++) {
                if (pass === 1) {
                    if (track.album && end - Date.now() > 5000) {
                        var albumFile = tryAlbum();
                        if (albumFile) return [albumFile];
                    }
                    cache = {};
                    NC_DEV_WRITE(T('research'));
                    currentSession = null;
                }
                for (var q = 0; q < list.length && end - Date.now() > 2000; q++) {
                    // 言語ごとに順位が入れ替わるため、同一クエリを曲の表記言語→英語の順で回す。
                    var langs = languages(track);
                    for (var l = 0; l < langs.length && end - Date.now() > 2000; l++) {
                        try {
                            var hits = search(list[q], langs[l], end-2200).map(function (hit) { return { hit: hit, score: score(hit, track) }; })
                                .filter(function (x) { return x.score !== null; }).sort(function (a, b) { return b.score - a.score; });
                            for (var h = 0; h < hits.length && end - Date.now() > 2000; h++) {
                                var hit = hits[h].hit;
                                if (tried[hit.id]) continue;
                                tried[hit.id] = true;
                                if (!currentSession) currentSession = session(end);
                                var file = fileFor(hit, track, end, currentSession, false, intelligentSaving);
                                if (file) return [file];
                            }
                        } catch (e) {
                            NC_DEV_WRITE(TF('hook-failed', scrub(e.message || e)));
                            if (e.rateLimited) throw e;
                            if (e.message === BUDGET) { outOfTime = true; pass = 2; l = langs.length; q = list.length; }
                        }
                    }
                }
            }
        } catch (e) {
            // レート制限中: results対応の本体にはoutcomeで答える(旧本体では投げる)。
            if (e.rateLimited && hasResults()) return rateLimited();
            // 予算切れ(アルバム経路の途中を含む)も「見つからない」ではなく「後で再試行」へ。
            if (e.message === BUDGET) { outOfTime = true; } else { throw e; }
        }
        // 台帳が満ちたまま答えを返すときも「レート制限中」を返す(見つからない誤登録を防ぐ)。
        if (balance() <= 0) {
            if (hasResults()) return rateLimited();
            throw new Error(T('rate-limited-throw'));
        }
        // 予算を使い切って検索を終えられなかった曲も、見つからないとは書かない。
        if ((outOfTime || end-Date.now()<=2200) && hasResults()) return { outcome: 'network', detail: T('search-no-answer') };
        NC_DEV_WRITE(Object.keys(tried).length ? T('candidates-not-fetched') : T('not-found'));
        return [];

    }

    // A verified CDN expiry is distinct from our conservative unknown-expiry TTL.
    // Preserve a 60s safety margin and cap in-memory reuse to 60s.
    function mediaCacheTtl(url,now) {
        var query=String(url||'').split('?')[1]||'', expires=[], parts=query.split('&');
        for(var i=0;i<parts.length;i++){
            var m=/^(?:expire|expires|expiration|exp)=([0-9]{10}|[0-9]{13})$/i.exec(parts[i]);
            if(m)expires.push(Number(m[1])*(m[1].length===10?1000:1));
        }
        return expires.length?Math.min(60000,Math.max(0,Math.min.apply(null,expires)-now-60000)):3000;
    }

    function toAudio(file,track) {
        if(!file||(file.format!=='opus'&&file.format!=='m4a')||
            !/^https:\/\/[^\s]+\.googlevideo\.com\//i.test(String(file.url||'')))return null;
        var opus=file.format==='opus';
        var out={url:file.url,headers:file.headers||{},
            mimeType:opus?'audio/webm':'audio/mp4',
            codec:opus?'opus':'aac',
            bitrateKbps:Math.round(Number(file.nominalBitrate||0)/1000),bitrateVerified:false,
            source:'YouTube Music · '+(opus?'Opus':'AAC')+
                (file.nominalBitrate>0?' · '+Math.round(file.nominalBitrate/1000)+' kbps nominali':'')+' · Nalivy',
            expiresInMs:mediaCacheTtl(file.url,Date.now()),durationMs:Number(track.durationMs)||Number(file.durationMs)||undefined};
        if(/^[-_A-Za-z0-9]{11}$/.test(String(file.ytmVideoId||'')))out._nalivyYtmVideoId=file.ytmVideoId;
        var others=(file._nalivyAlternates||[]).map(function(f){return toAudio(f,track);}).filter(Boolean);
        if(others.length)out._nalivyAlternates=others.slice(0,2);
        return out;
    }
    // BEGIN SIMPLY RESCUE: official alternate recordings only, after exact playback fails.
    function alternativeEdition(hit,track) {
        if(!hit||!track||!Array.isArray(hit.artists)||recordingVersions(track.title)||
           /\b(?:single version|radio version)\b/i.test(track.title||''))return null;
        var raw=normalized(hit.title), marker=/\s*(?:[([]\s*(live(?:\s+(?:version|at\s+[^)\]]+|from\s+[^)\]]+))?|remix|acoustic(?:\s+version)?)\s*[)\]]|[-–—]\s*(live(?:\s+version)?|remix|acoustic(?:\s+version)?))\s*$/i.exec(raw);
        if(!marker)return null;
        var version=String(marker[1]||marker[2]).toLowerCase().split(/\s+/)[0];
        if(recordingVersions(raw)!==version)return null;
        var base=title(raw.slice(0,marker.index)), want=title(track.title);
        if(!base||base!==want)return null;
        var requested=artistNames(track), credits=hit.artists.map(artist).filter(Boolean);
        if(!requested.length||!credits.length||!requested.every(function(n){return credits.indexOf(n)>=0;})||!credits.every(function(n){return requested.indexOf(n)>=0;}))return null;
        var length=Number(hit.seconds)*1000, expected=Number(track.durationMs);
        if(!expected||!isFinite(length)||length<Math.max(60000,expected*0.65)||length>expected*1.5)return null;
        return {kind:version,distance:Math.abs(length-expected),duration:length};
    }
    function resolveAlternative(track,budgetMs) {
        if(!track||/^ytmusic:episode:/.test(String(track.uri||''))||track.ahead===true||budgetMs<4000)return null;
        var end=Date.now()+Math.min(6500,budgetMs), query=String(track.title||'')+' '+String(track.artist||'');
        try{
            var hits=search(query,languages(track)[0]||'en',end-2600),rank=[];
            hits.slice(0,30).forEach(function(hit){if(track._nalivyRefresh===true&&hit.id===track._nalivyFailedYtmId)return;var match=alternativeEdition(hit,track);if(match)rank.push({hit:hit,match:match});});
            rank.sort(function(a,b){return a.match.distance-b.match.distance;});
            var sessionInfo=null;
            for(var i=0;i<Math.min(2,rank.length)&&end-Date.now()>2400;i++){
                var row=rank[i], surrogate={};Object.keys(track).forEach(function(k){surrogate[k]=track[k];});
                surrogate.durationMs=row.match.duration;
                if(!sessionInfo)sessionInfo=session(end);
                var file=fileFor(row.hit,surrogate,end,sessionInfo,false,true);
                if(!file)continue;
                surrogate.durationMs=Number(file.durationMs)||row.match.duration;
                var audio=toAudio(file,surrogate);
                if(!audio)continue;
                audio.source='YouTube Music · Simply Rescue: '+row.match.kind;
                audio.expiresInMs=Math.min(3000,Number(audio.expiresInMs)||0);
                (audio._nalivyAlternates||[]).forEach(function(a){a.source=audio.source;a.expiresInMs=Math.min(3000,Number(a.expiresInMs)||0);});
                return audio;
            }
        }catch(ignored){}
        return null;
    }
    // END SIMPLY RESCUE
    // BEGIN RECORDING MEMORY: bounded, profile-local IDs confirmed by playback progress.
    var pendingRecording=Object.create(null);
    function safeRecordingKey(id){return /^[A-Za-z0-9_-]{3,100}$/.test(id)&&id!=='__proto__'&&id!=='constructor'&&id!=='prototype';}
    function recordingOwner(){return String(myspoti.settings.get('b63Profile')||'default').replace(/[^a-z0-9_-]/gi,'').slice(0,40);}
    function recordingKey(track){return JSON.stringify(['matching-v5',track.id,track.title,track.artist,track.artists||[],track.album||'',Number(track.durationMs)||0,String(track.isrc||'')]);}
    function recordingStore(owner){var v=myspoti.storage.get('ytm_played_recordings_v2_'+owner);return v&&typeof v==='object'?v:{};}
    function rememberCandidate(track,out){
        if(!track||!track.id||track.ahead===true||!out||!/^YouTube Music · (?:Opus|AAC)/.test(String(out.source||''))||!/^[-_A-Za-z0-9]{11}$/.test(String(out._nalivyYtmVideoId||'')))return;
        var id=String(track.id),owner=recordingOwner();if(!safeRecordingKey(id))return;
        if(Object.keys(pendingRecording).length>=32)pendingRecording=Object.create(null);
        pendingRecording[id]={owner:owner,key:recordingKey(track),videoId:out._nalivyYtmVideoId,at:Date.now()};
    }
    function confirmPlayed(event){
        try{
            if(!event||event.type!=='progress'||event.origin!=='audio-source'||event.providerId!=='nalivy.core'||Number(event.playedMs)<10000||!event.track)return;
            var id=String(event.track.id||'');if(!safeRecordingKey(id))return;var p=pendingRecording[id];
            if(!p||p.owner!==recordingOwner()||Date.now()-p.at>120000||Number(event.timestamp)-p.at<10000||event._nalivyPlayedYtmId!==p.videoId)return;
            var rows=recordingStore(p.owner);rows[id]={key:p.key,videoId:p.videoId,at:Date.now()};
            Object.keys(rows).sort(function(a,b){return Number(rows[b].at)-Number(rows[a].at);}).slice(128).forEach(function(k){delete rows[k];});
            myspoti.storage.set('ytm_played_recordings_v2_'+p.owner,rows);delete pendingRecording[id];
            NC_DEV_WRITE('[RECORDING-MEMORY] YTM confirmed');
            return true;
        }catch(ignored){}
    }
    function resolveRemembered(track,budget,smart){
        if(!track||!track.id||track.ahead===true||/^ytmusic:/.test(String(track.uri||''))||budget<2600)return null;
        try{
            var owner=recordingOwner(),id=String(track.id);if(!safeRecordingKey(id))return null;
            var rows=recordingStore(owner),row=rows[id];
            if(!row)return null;
            if(track._nalivyRefresh!==true&&row.key===recordingKey(track)&&Date.now()-Number(row.at)<7*86400000&&/^[-_A-Za-z0-9]{11}$/.test(String(row.videoId||''))){
                try{var end=Date.now()+budget,stream=toAudio(fileFor({id:row.videoId},track,end,session(end),false,smart),track);
                    if(stream)return stream;}catch(ignoredMedia){}
            }
            delete rows[id];myspoti.storage.set('ytm_played_recordings_v2_'+owner,rows);
        }catch(ignored){}
        return null;
    }
    // END RECORDING MEMORY
    // Echo helper: one YouTube Music search for the real track length of search-feed
    // candidates (title + artist pairs). Strict title/artist match only; no audio probe.
    function lookupDurations(payload, budgetMs) {
        var out = [];
        try {
            var cands = (payload && payload.candidates) || [];
            if (!Array.isArray(cands) || !cands.length) return null;
            for (var ci = 0; ci < cands.length; ci++) out.push(0);
            var query = String(payload && payload.query || '').trim();
            if (!query || query.length > 240) return { durationsMs: out };
            var ms = Math.max(1400, Math.min(4000, Number(budgetMs) || 2200));
            var end = Date.now() + ms;
            var first = cands[0] || {};
            var meta = { title: String(first.title || query), artist: String(first.artist || '') };
            var hits = search(query, languages(meta)[0] || 'en', end) || [];
            var want = [];
            for (var k = 0; k < cands.length; k++) {
                var ct = title(String(cands[k] && cands[k].title || ''));
                var cn = artistNames({ artist: String(cands[k] && cands[k].artist || '') });
                if (!ct || !cn.length) continue;
                want.push({ i: k, title: ct, names: cn, version: recordingVersions(String(cands[k] && cands[k].title || '')) });
            }
            if (!want.length) return { durationsMs: out };
            hits.slice(0, 20).forEach(function (hit) {
                if (!hit || !(Number(hit.seconds) > 0)) return;
                var rawTitle = String(hit.title || '');
                var got = title(rawTitle);
                if (!got) return;
                var hitVer = recordingVersions(rawTitle);
                var channels = [];
                (hit.artists || []).forEach(function (a) { var c = artist(String(a)); if (c && channels.indexOf(c) < 0) channels.push(c); });
                if (!channels.length) return;
                var seconds = Number(hit.seconds);
                want.forEach(function (w) {
                    if (out[w.i] > 0 || hitVer !== w.version) return;
                    var ts = similarity(got, w.title);
                    if (w.title.length >= 3 && got.indexOf(w.title) >= 0) ts = Math.max(ts, 0.9);
                    if (ts < 0.85) return;
                    var okArtist = false;
                    channels.forEach(function (c) {
                        if (okArtist) return;
                        w.names.forEach(function (n) {
                            if (c === n) { okArtist = true; return; }
                            if (n.length >= 4 && c.indexOf(n) >= 0) okArtist = true;
                            else if (c.length >= 4 && n.indexOf(c) >= 0) okArtist = true;
                        });
                    });
                    if (okArtist) out[w.i] = Math.round(seconds * 1000);
                });
            });
        } catch (ignored) {}
        return { durationsMs: out };
    }
    return {lookup: lookupDurations, rememberCandidate:rememberCandidate,confirmPlayed:confirmPlayed,resolveRemembered:resolveRemembered,resolveAlternative: resolveAlternative, resolveVideo:resolveVideo, resolveVideoExact:function(track,budgetMs){
        var uri=String(track&&track.uri||'');
        var id=/^(?:youtube:video|ytmusic:episode):([A-Za-z0-9_-]{11})$/.exec(uri);
        if(!id||budgetMs<4100)return null;
        var end=Date.now()+Math.min(12000,budgetMs),isVideo=/^youtube:video:/.test(uri);
        var diag=isVideo?{}:null,attempts=1;
        var out=resolveNewPipeAudio({id:id[1]},track,end,false,true,diag);
        // One re-extraction of the identical ID within the original budget.
        // No new provider, permissions, worker, or identity relaxation.
        if(isVideo&&!out&&diag.retryable===true&&!diag.blockRetry&&
           track.ahead!==true&&track._nalivyLowCost!==true&&end-Date.now()>=4100){
            try{myspoti.log('[YT-VIDEO] stage=exact-retry result=start reason='+diag.reason+' remaining_ms='+Math.max(0,end-Date.now()));}catch(ignored){}
            attempts++;diag={};
            out=resolveNewPipeAudio({id:id[1]},track,end,false,true,diag);
        }
        try{myspoti.log('[YT-VIDEO] stage=exact result='+(out?'descriptor':'unconfirmed')+' kind='+(isVideo?'video':'episode')+' attempts='+attempts+(diag&&!out?' reason='+(diag.reason||'unconfirmed'):''));}catch(ignored){}
        return out;
    }, resolve: function(track, budgetMs, intelligentSaving) {
        // Metadata Home/search cards may have duration=0 or no artist until
        // the detail is fetched. Exact provider identity is enough for a safe
        // playback attempt, but text-matched fallback keeps its strict checks.
        var uri=String(track&&track.uri||'');
        var direct=/^ytmusic:(?:track|episode):([A-Za-z0-9_-]{11})$/.exec(uri);
        var episode=/^ytmusic:episode:[A-Za-z0-9_-]{11}$/.test(uri);
        if (!track || (!direct && (!String(track.title||'').trim() ||
            !String(track.artist||'').trim() || !(Number(track.durationMs)>0)))) return null;
        var end = Date.now() + (budgetMs || 8000);
        try {
            if (direct && end-Date.now()>2200 && (episode||track._nalivyRefresh!==true||direct[1]!==track._nalivyFailedYtmId)) {
                // Preserve the direct YTM route; a native fallback may only open the same ID.
                try{
                    var sessionInfo=session(end);
                    var hit={id:direct[1], name:track.title};
                    var directly=fileFor(hit,track,end,sessionInfo,true,!!intelligentSaving && !episode);
                    var directStream=toAudio(directly,track);
                    if (directStream) return directStream;
                }catch(directError){NC_DEV_WRITE('[YTM exact] direct transport unconfirmed');}
                if(track._nalivyYtmExactOnly!==true&&end-Date.now()>=4100){
                    var nativeExact=resolveNewPipeAudio({id:direct[1]},track,end,!!intelligentSaving&&!episode,true);
                    if(nativeExact)return nativeExact;
                }
            }
            if (episode || track._nalivyYtmExactOnly===true || end-Date.now()<2200) return null; // exact SOLO and podcasts never search another ID
            var list=resolveTrack(track,end-Date.now(),!!intelligentSaving);
            if (!Array.isArray(list) || !list.length) return null;
            return toAudio(list[0],track);
        } catch (e) {
            // No signed URLs, session headers or payloads in logs.
            NC_DEV_WRITE('[YTM AAC] unavailable '+String(e&&e.name||'unknown'));
            return null;
        }
    }};
}());
/* ── Nalivy Core bridges: Qobuz and Tido lanes.
 *    Qobuz HQ      -> https://qbz-api.fly.dev/qobuz/2fa85f  (hi-res / lossless FLAC)
 *    Qobuz lossy   -> https://qbz-api.fly.dev/qobuz/5abf43  (MP3 320)
 *    Tido HQ/lossy -> https://tido.tido.tido.rickyaddons.dpdns.org/022d8050a1614bc9900714425968448e
 *                     (single manifest; HIRES/LOSSLESS for HQ, HIGH/LOW for lossy); when Tido answers 403 the lane falls back to
 *                     Monochrome (apiv2.monochrome.st, tracks.monochrome.st), then NetEase direct
 *                     search + Meting (qijieya) parallel lanes, then GD Studio,
 *                     the same fallbacks used by Tido-Bridge-Revera 1.3.1 (GPL-3.0).
 *    api.injahow.cn is NOT used: it answers with a 30 s 128 kbps preview.
 *    GPL-3.0. Derived from the Nalivy Qobuz/Tido bridge logic and the reference addons
 *    Qobuz-Bridge-Revera 1.0.0 and Tido-Bridge-Revera 1.3.1.
 * ─────────────────────────────────────────────────────────────────────────────────── */
var NC_BRIDGES = (function () {
  'use strict';
  var QOBUZ_HQ = { base: 'https://qbz-api.fly.dev/qobuz/2fa85f', provider: 'Qobuz', tiers: ['hi-res', 'lossless'] };
  var QOBUZ_LOSSY = { base: 'https://qbz-api.fly.dev/qobuz/5abf43', provider: 'Qobuz', tiers: ['mp3'] };
  var TIDO_HQ = { base: 'https://tido.tido.tido.rickyaddons.dpdns.org/022d8050a1614bc9900714425968448e', provider: 'Tido', tiers: ['HIRES', 'LOSSLESS'], lossy: false };
  var TIDO_LOSSY = { base: 'https://tido.tido.tido.rickyaddons.dpdns.org/022d8050a1614bc9900714425968448e', provider: 'Tido', tiers: ['HIGH', 'LOW'], lossy: true };
  var MONO_BASES = ['https://apiv2.monochrome.st/default', 'https://tracks.monochrome.st'];
  var NE_SEARCH = 'https://music.163.com/api/cloudsearch/pc';
  var METING = 'https://api.qijieya.cn/meting/';
  var GD_BASE = 'https://music-api.gdstudio.xyz/api.php';
  var UA = 'NalivyCore/1.3';

  // Short-lived cooldowns. Tido answers 403 upstream; it stays aside for 3 minutes.
  // They survive a JS restart (bounded, short TTL): a dead upstream is not asked again at once.
  var cool = {}, COOL_STORE = 'nc_bridge_cool_v1', coolLoaded = false;
  function loadCool() {
    if (coolLoaded) return;
    coolLoaded = true;
    try {
      var v = myspoti.storage.get(COOL_STORE), now = Date.now();
      if (v && typeof v === 'object' && Object.prototype.toString.call(v) !== '[object Array]') {
        Object.keys(v).forEach(function (k) { var until = Number(v[k]); if (until > now && until <= now + 900000) cool[k] = until; });
      }
    } catch (ignored) {}
  }
  function saveCool() {
    try {
      var now = Date.now(), keys = Object.keys(cool).filter(function (k) { return cool[k] > now; });
      keys.sort(function (a, b) { return cool[a] - cool[b]; });
      var out = {};
      keys.slice(-16).forEach(function (k) { out[k] = cool[k]; });
      myspoti.storage.set(COOL_STORE, out);
    } catch (ignored) {}
  }
  function cooled(key) { loadCool(); return !!cool[key] && cool[key] > Date.now(); }
  // GD Studio is the NetEase URL provider too: a 5xx there holds both paths for 5 minutes.
  function gdHeld() {
    if (cooled('gd')) return true;
    try { return Number(myspoti.storage.get('nc_gd_hold_v1') || 0) > Date.now(); } catch (ignored) { return false; }
  }
  function coolDown(key, ms) { loadCool(); cool[key] = Date.now() + (ms || 60000); saveCool(); }
  function coolAfter(status, response, fallbackMs) {
    if (status === 429) {
      var after = neteaseRetryAfter(response);
      return Math.max(30000, Math.min(900000, after || fallbackMs || 60000));
    }
    return fallbackMs || 60000;
  }
  function clean(v) { return String(v == null ? '' : v).replace(/^\s+|\s+$/g, ''); }
  function hasFeature(name) {
    try { return !!(myspoti.features && myspoti.features.indexOf(name) >= 0); } catch (ignored) { return false; }
  }
  // First Available: no speculative backup requests; a lane asks the next source only if needed.
  function firstAvailable() {
    try {
      var v = myspoti.settings.get('firstAvailable');
      return v === true || String(v).toLowerCase() === 'true' || String(v) === '1';
    } catch (ignored) { return false; }
  }
  function query(params) {
    try { if (typeof myspoti.query === 'function') return myspoti.query(params); } catch (ignored) {}
    var parts = [];
    Object.keys(params || {}).forEach(function (k) {
      parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(params[k])));
    });
    return parts.join('&');
  }
  function hdr(r, name) {
    if (!r || !r.headers) return '';
    var v = r.headers[String(name).toLowerCase()];
    return v == null ? '' : String(v);
  }
  function request(url, deadline, headers, maxMs) {
    var left = deadline - Date.now();
    if (left < 700) return null;
    var timeout = Math.max(700, Math.floor(Math.min(maxMs || 5000, left - 200)));
    try {
      return myspoti.http.get(url, {
        timeout: timeout,
        headers: Object.assign({ 'User-Agent': UA }, headers || {})
      });
    } catch (e) { return null; }
  }
  function httpJson(url, deadline, headers, maxMs) {
    var r = request(url, deadline, Object.assign({ 'Accept': 'application/json' }, headers || {}), maxMs || 5000);
    if (!r || !r.ok) { return { data: null, status: r ? r.status : 0, headers: r ? r.headers : null }; }
    try { return { data: r.json(), status: r.status, headers: r.headers }; }
    catch (e) { return { data: null, status: r.status, headers: r.headers }; }
  }
  function fixText(s) {
    var t = String(s == null ? '' : s);
    if (!/[\u0080-\u00ff]/.test(t)) return t;
    var out = '';
    for (var i = 0; i < t.length; i++) {
      var c = t.charCodeAt(i);
      if (c < 0x80) { out += t.charAt(i); continue; }
      if (c < 0xc0) return t;
      var n = c < 0xe0 ? 1 : (c < 0xf0 ? 2 : 3);
      if (i + n >= t.length) return t;
      var cp = c & (n === 1 ? 0x1f : (n === 2 ? 0x0f : 0x07));
      for (var k = 1; k <= n; k++) {
        var cc = t.charCodeAt(i + k);
        if ((cc & 0xc0) !== 0x80) return t;
        cp = (cp << 6) | (cc & 0x3f);
      }
      if (cp > 0x10ffff) return t;
      out += String.fromCharCode(cp);
      i += n;
    }
    return out;
  }
  function artistText(v) {
    if (Object.prototype.toString.call(v) === '[object Array]') {
      return v.map(function (a) { return typeof a === 'string' ? a : (a && a.name) || ''; }).filter(Boolean).join(' ');
    }
    return v && typeof v === 'object' ? (v.name || '') : clean(v);
  }
  function firstArtist(track) {
    var raw = track && (track.artist || track.artists);
    if (Object.prototype.toString.call(raw) === '[object Array]') {
      var arr = raw.map(artistText).filter(Boolean);
      return arr.length ? arr[0] : '';
    }
    if (raw && typeof raw === 'object') return raw.name || '';
    return clean(raw).split(/\s*(?:,|&|;|feat\.?|ft\.?|featuring)\s*/i)[0] || '';
  }
  function tidyTitle(v) {
    return clean(v)
      .replace(/\s*[\[(]\s*(?:feat\.?|ft\.?|featuring|with)\s[^)\]]*[\])]/gi, '')
      .replace(/\s+-\s+(?:remaster(?:ed)?|radio edit|single version|album version|explicit|clean)\b.*$/gi, '')
      .replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
  }
  function queryOf(track) {
    var title = tidyTitle(track && track.title);
    var who = artistText(track && (track.artist || track.artists));
    return clean((title + ' ' + who).slice(0, 240));
  }
  function queryTight(track) {
    return clean((firstArtist(track) + ' - ' + tidyTitle(track && track.title)).slice(0, 240));
  }
  function candidate(it) {
    var artists = it.artist || it.artists || '';
    return {
      id: String(it.id), title: String(it.title), artist: artistText(artists),
      album: it.album || '', duration: Number(it.duration || 0), isrc: it.isrc || ''
    };
  }
  function toleranceMs(track) {
    var raw = track && track.matchToleranceMs;
    if (raw === undefined || raw === null || raw === '') {
      try { raw = myspoti.settings.get('matchToleranceMs'); } catch (ignored) {}
    }
    var n = Number(raw);
    if (!isFinite(n) || n < 0) n = 15000;
    return Math.min(30000, Math.round(n));
  }
  function pick(track, items) {
    if (Object.prototype.toString.call(items) !== '[object Array]') return [];
    var best = [];
    for (var i = 0; i < items.length && i < 20; i++) {
      var it = items[i];
      if (!it || it.id == null || !it.title) continue;
      var mapped = candidate(it);
      var ev = NALIVY_CORE_MATCH.relay.evaluate(mapped, track);
      if (!ev) continue;
      if (ev.score >= 60) best.push({ item: mapped, score: ev.score, isrcMatched: ev.matched === true });
    }
    if (!best.length) {
      // Lenient pass: a near-exact title match and the same artist (or exact ISRC) still plays
      // instead of ending with no match. A different artist is never accepted on title alone.
      var tol = toleranceMs(track);
      var hasWantedArtist = NALIVY_CORE_MATCH.relay.hasArtist(track);
      for (var j = 0; j < items.length && j < 20; j++) {
        var it2 = items[j];
        if (!it2 || it2.id == null || !it2.title) continue;
        var mapped2 = candidate(it2);
        if (NALIVY_CORE_MATCH.relay.incompatibleEdition(mapped2, track)) continue;
        var tScore = NALIVY_CORE_MATCH.relay.titleScore(mapped2, track);
        var aScore = NALIVY_CORE_MATCH.relay.artistScore(mapped2, track);
        var durDiff = Number(track && track.durationMs || 0) - Number(mapped2.duration || 0) * 1000;
        if (track && track.durationMs && mapped2.duration && Math.abs(durDiff) > tol) continue;
        var isrcMatch = !!(track.isrc && mapped2.isrc && String(track.isrc).toUpperCase() === String(mapped2.isrc).toUpperCase());
        if (!isrcMatch) {
          // Align with Combine: a lenient match keeps the complete normalized title
          // (featured credits aside) and a close primary artist. A shortened title
          // ("Evil" for "Evil Deeds") is never accepted on title alone.
          if (!NALIVY_CORE_MATCH.relay.sameTitle(mapped2, track)) continue;
          if (tScore < 0.85) continue;
          if (hasWantedArtist && aScore < 0.60) continue;
        }
        var score2 = Math.round(tScore * 70 + aScore * 20 + (isrcMatch ? 10 : 0));
        best.push({ item: mapped2, score: Math.min(100, score2), isrcMatched: isrcMatch });
      }
    }
    if (!best.length) return [];
    best.sort(function (a, b) { return b.score - a.score; });
    return best.slice(0, 5);
  }

  // ── media helpers ────────────────────────────────────────────────────────────────
  var DENIED_HEADERS = ['host', 'content-length', 'connection', 'cookie', 'transfer-encoding', 'proxy-authorization', 'upgrade'];
  function safeHeaders(src) {
    var h = {};
    if (!src || typeof src !== 'object' || Object.prototype.toString.call(src) === '[object Array]') return h;
    Object.keys(src).slice(0, 20).forEach(function (k) {
      var v = String(src[k] == null ? '' : src[k]);
      if (/^[A-Za-z0-9-]+$/.test(k) && DENIED_HEADERS.indexOf(k.toLowerCase()) < 0 && !/[\r\n]/.test(v)) h[k] = v;
    });
    return h;
  }
  function allowedUrl(url, provider) {
    var s = clean(url);
    if (!/^https:\/\//i.test(s) || /[\s\u0000-\u001f]/.test(s)) return '';
    var m = /^https:\/\/([^/?#]+)/i.exec(s);
    if (!m) return '';
    var host = m[1].toLowerCase();
    if (/\s/.test(host) || /\\/.test(s)) return '';
    if (provider === 'Qobuz') {
      if (host === 'streaming-qobuz-std.akamaized.net' || host === 'streaming-qobuz-hires.akamaized.net' ||
          host === 'qobuz.com' || /\.qobuz\.com$/.test(host)) return s;
      return '';
    }
    return /^[a-z0-9.-]+$/.test(host) ? s : '';
  }
  function mediaFrom(provider, stream, match, track) {
    if (!stream || typeof stream !== 'object') return null;
    if (stream.encrypted === true) return null;
    var url = allowedUrl(stream.url, provider);
    if (!url) return null;
    var codec = clean(stream.codec || stream.format || stream.container).toLowerCase();
    if (codec === 'm4a' || codec === 'mp4') codec = 'aac';
    if (codec === 'webm') codec = 'opus';
    if (['flac', 'mp3', 'aac', 'opus'].indexOf(codec) < 0) return null;
    var out = { url: url, codec: codec, provider: provider, format: codec, isrcMatched: match.isrcMatched === true };
    var depth = Number(stream.bitDepth || 0), rate = Number(stream.sampleRate || 0);
    if (rate > 0 && rate < 1000) rate *= 1000;
    if (depth >= 8 && depth <= 32 && codec === 'flac') out.bitDepth = Math.round(depth);
    if (rate >= 8000 && rate <= 768000) out.sampleRate = Math.round(rate);
    var h = safeHeaders(stream.headers);
    if (Object.keys(h).length) out.headers = h;
    var exp = Number(stream.expiresInMs || 0) || 0;
    var et = /[?&]etsp=([0-9]+)/.exec(url);
    if (et) {
      var left = Number(et[1]) * 1000 - Date.now() - 10000;
      exp = exp > 0 ? Math.min(exp, left) : left;
    }
    var at = Number(stream.expiresAt || 0) || 0;
    if (at > 0) exp = at * 1000 - Date.now() - 15000;
    out.expiresInMs = exp > 0 ? Math.max(0, Math.min(600000, Math.round(exp))) : 300000;
    var dur = Number(match.item.duration || 0) * 1000;
    if (!(dur > 0)) dur = Number(track && track.durationMs || 0);
    if (dur > 0) out.durationMs = Math.round(dur);
    return out;
  }

  // ── Qobuz (uses /resolve first, as Qobuz-Bridge-Revera 1.0.0 does) ─────────────────
  function resolveQobuz(cfg, track, deadline) {
    // Cooldown is per host: HQ and lossy share the same qbz-api host, so a dead host rests both.
    var key = 'qobuz:' + String(cfg.base).replace(/^(https?:\/\/[^/]+).*$/, '$1');
    var start = Date.now();
    if (cooled(key)) return null;
    var q = queryOf(track);
    var _missKey = 'qobuz_miss_v1';
    var _trackId = (tidyTitle(track.title) + '|' + firstArtist(track) + '|' + Number(track.durationMs || 0)).toLowerCase();
    if (!(track && track._nalivyRefresh === true)) {
      try { var _mm = myspoti.storage.get(_missKey) || {}; if (Number(_mm[_trackId]) > Date.now()) return null; } catch (ignored) {}
    }
    var isrc = clean(track.isrc).toUpperCase();
    if (!q && !isrc) return null;
    var matches = [];
    var artist = firstArtist(track);
    var rp = { title: tidyTitle(track.title).slice(0, 240), artist: artist.slice(0, 160) };
    if (isrc) rp.isrc = isrc;
    if (Number(track.durationMs || 0) > 0) rp.durationMs = Math.round(Number(track.durationMs));
    var resolveUrl = (rp.title && rp.artist) ? cfg.base + '/resolve?' + query(rp) : '';
    var searchUrl = cfg.base + '/search?' + query({ q: (tidyTitle(track.title) + ' ' + firstArtist(track)).slice(0, 240), limit: 8 });
    function addResolved(data) {
      var item = data && (data.item || data.track);
      if (!item) return;
      var found = pick(track, [{
        id: item.id, title: item.title, artist: item.artist || item.artists,
        album: item.album || '', duration: item.duration || 0, isrc: item.isrc || ''
      }]);
      for (var f = 0; f < found.length; f++) matches.push(found[f]);
    }
    function addSearch(data) {
      if (!data || !data.tracks) return;
      var list = pick(track, data.tracks);
      for (var f = 0; f < list.length && matches.length < 6; f++) matches.push(list[f]);
    }
    // /resolve first (fast, Qobuz-Bridge style); /search only if /resolve found nothing.
    // /search uses a tidy title + first artist so qbz-api answers in ~2-4 s instead of 5-9 s.
    function qobuzOutage(status) { return status === 401 || status === 403 || status >= 500; }
    // ISRC present: /resolve alone is enough (one round trip less); /search is only a
    // fallback when /resolve finds nothing. Without ISRC, /resolve and /search run in
    // parallel when the host supports http.all; otherwise they stay sequential.
    var hasIsrc = !!isrc, resolveOnly = hasIsrc || firstAvailable();
    var resolved = null, search = null;
    // qbz-api often answers in 6-8 s: give /resolve and /search up to 8 s, always clamped
    // to the lane deadline. Qobuz runs first among the HQ lanes, so a slow answer still
    // fits the 10 s lane cap (resolve + stream).
    var QBZ_RESOLVE_MS = 12000, QBZ_SEARCH_MS = 10000;
    if (resolveOnly) {
      if (resolveUrl) resolved = httpJson(resolveUrl, deadline, null, QBZ_RESOLVE_MS);
    } else if (hasFeature('http.all') && typeof myspoti.http.all === 'function') {
      // Respect the lane deadline: the batch must never wait longer than the caller allows.
      var qleft = Math.max(400, deadline - Date.now() - 150);
      var reqs = [];
      if (resolveUrl) reqs.push({ url: resolveUrl, headers: { 'Accept': 'application/json' }, timeout: Math.max(500, Math.min(QBZ_RESOLVE_MS, qleft)) });
      reqs.push({ url: searchUrl, headers: { 'Accept': 'application/json' }, timeout: Math.max(500, Math.min(QBZ_SEARCH_MS, qleft)) });
      try {
        var allRes = myspoti.http.all(reqs);
        if (resolveUrl) resolved = allRes && allRes[0];
        search = allRes && allRes[resolveUrl ? 1 : 0];
        // normalise to the httpJson shape
        var norm = function (r) {
          if (!r) return { data: null, status: 0, headers: null };
          var st = Number(r.status) || 0;
          if (st === 0 && r.ok) st = 200;
          var d = null;
          try { d = (typeof r.json === 'function') ? r.json() : r.data; } catch (e) { d = r.data || null; }
          return { data: d, status: st, headers: r.headers || null };
        };
        if (resolveUrl) resolved = norm(resolved);
        search = norm(search);
      } catch (e) { resolved = null; search = null; }
    }
    if (resolveUrl && !resolved) resolved = httpJson(resolveUrl, deadline, null, QBZ_RESOLVE_MS);
    if (!resolveOnly && !search) search = httpJson(searchUrl, deadline, null, QBZ_SEARCH_MS);
    if (resolveUrl && resolved) {
      if (resolved.status === 429) { coolDown(key, 60000); return null; }
      if (qobuzOutage(resolved.status)) { coolDown(key, 45000); return null; }
      addResolved(resolved.data);
    }
    // First Available or ISRC given, but /resolve had no match (and is not an outage): /search once.
    if (resolveOnly && !search && !matches.length && deadline - Date.now() > 2200 &&
        !(resolved && (resolved.status === 429 || qobuzOutage(resolved.status)))) {
      search = httpJson(searchUrl, deadline, null, QBZ_SEARCH_MS);
    }
    if (!matches.length && search) {
      if (search.status === 429) { coolDown(key, 60000); return null; }
      if (qobuzOutage(search.status)) { coolDown(key, 45000); return null; }
      if (!search.data) {
        // No answer at all (DNS / connection / timeout): the host is down, not slow.
        // Rest it 5 minutes so the next songs do not wait on it again.
        coolDown(key, search.status === 0 ? 300000 : 60000);
        try { myspoti.log('[NC-QOBUZ] result=miss reason=transport ms=' + (Date.now() - start) + ' http=' + (search.status || 0)); } catch (ignored) {}
        return null;
      }
      addSearch(search.data);
    }
    if (matches.length) {
      matches.sort(function (a, b) { return b.score - a.score; });
      matches = matches.slice(0, 3);
    }
    // Three matched candidates are enough: every extra one costs the time of a stream call.
    for (var m = 0; m < matches.length && m < 3 && deadline - Date.now() > 900; m++) {
      for (var i = 0; i < cfg.tiers.length && deadline - Date.now() > 900; i++) {
        var streamUrl = cfg.base + '/stream/' + encodeURIComponent(matches[m].item.id) + '?' + query({ quality: cfg.tiers[i] });
        var stream = httpJson(streamUrl, deadline, null, 12000);
        // Single retry on timeout (network blip): one short attempt before giving up.
        if (!stream.data && stream.status === 0 && deadline - Date.now() > 2500) {
          stream = httpJson(streamUrl, deadline, null, 3000);
        }
        if (stream.status === 429) { coolDown(key, coolAfter(429, stream)); return null; }
        if (qobuzOutage(stream.status)) { coolDown(key, 45000); return null; }
        if (!stream.data) continue;
        var media = mediaFrom(cfg.provider, stream.data, matches[m], track);
        if (media) {
          coolDown(key, 0);
          try { myspoti.log('[NC-QOBUZ] result=found quality=' + cfg.tiers[i] + ' ms=' + (Date.now() - start)); } catch (ignored) {}
          return media;
        }
      }
    }
    if (matches.length === 0) {
      try { var _mm2 = myspoti.storage.get(_missKey) || {}; _mm2[_trackId] = Date.now() + 60000; myspoti.storage.set(_missKey, _mm2); } catch (ignored) {}
    }
    var qTransport = !matches.length &&
      ((resolved && !resolved.data && resolved.status === 0) || (search && !search.data && search.status === 0));
    if (qTransport) coolDown(key, 300000);
    try { myspoti.log('[NC-QOBUZ] result=miss matches=' + matches.length + ' ms=' + (Date.now() - start) + (qTransport ? ' transport=1' : '')); } catch (ignored) {}
    return null;
  }

  // ── Tido lane with NetEase + Meting + GD Studio fallbacks ────────────────────────
  var recCache = {};
  function recKey(track) {
    return String(track.isrc || '') + '|' + tidyTitle(track.title).toLowerCase() + '|' + firstArtist(track).toLowerCase() + '|' + Number(track.durationMs || 0);
  }
  function saveRec(track, ans) {
    var k = recKey(track);
    recCache[k] = { at: Date.now(), ans: ans };
    var keys = Object.keys(recCache);
    if (keys.length > 24) {
      keys.sort(function (a, b) { return recCache[a].at - recCache[b].at; });
      while (keys.length > 24) delete recCache[keys.shift()];
    }
  }
  function cachedRec(track, lossy) {
    var e = recCache[recKey(track)];
    if (!e || Date.now() - e.at > 120000) return null;
    if (lossy && e.ans.codec === 'flac') return null;
    return e.ans;
  }
  function flacInfo(chunk) {
    var s = String(chunk || '');
    if (s.length < 26 || s.substring(0, 4) !== 'fLaC') return null;
    var b = [];
    for (var i = 0; i < 26; i++) b.push(s.charCodeAt(i) & 0xff);
    var sampleRate = (b[18] << 12) | (b[19] << 4) | (b[20] >> 4);
    var bitDepth = (((b[20] & 0x01) << 4) | (b[21] >> 4)) + 1;
    var samples = (b[21] & 0x0f) * 4294967296 + b[22] * 16777216 + b[23] * 65536 + b[24] * 256 + b[25];
    if (!sampleRate || sampleRate > 1048575 || bitDepth < 4 || bitDepth > 32) return null;
    return { sampleRate: sampleRate, bitDepth: bitDepth, seconds: samples ? samples / sampleRate : 0 };
  }
  function probeFile(url, track, deadline) {
    var r = request(url, deadline, { 'Range': 'bytes=0-63', 'Accept': '*/*' }, 1600);
    if (!r) return null;
    if (r.status >= 400) return null;
    if (r.status !== 200 && r.status !== 206) return null;
    var body = '';
    try { body = typeof r.body === 'string' ? r.body : ''; } catch (ignored) {}
    var cr = hdr(r, 'content-range');
    var m = /\/(\d+)\s*$/.exec(cr);
    var cl = hdr(r, 'content-length');
    var bytes = m ? Number(m[1]) : (cl ? Number(cl) : 0);
    var info = flacInfo(body);
    var codec = info ? 'flac' : (/\.flac(\?|$)/i.test(url) ? 'flac' : (/\.mp3(\?|$)/i.test(url) || body.substring(0, 3) === 'ID3' ? 'mp3' : ''));
    var trackSec = Math.round(Number(track.durationMs || 0) / 1000);
    if (info && info.seconds > 0 && trackSec > 0 && info.seconds < trackSec - 10 && info.seconds < trackSec * 0.7) return null; // 30 s preview
    return { codec: codec, bitDepth: info ? info.bitDepth : 0, sampleRate: info ? info.sampleRate : 0, bytes: bytes };
  }
  function pickNe(songs, track) {
    // Same matcher as Qobuz/Tido: an exact ISRC is a bonus, a different one does not
    // reject the same recording (Spotify and NetEase often carry different ISRCs).
    var mapped = [], back = [];
    for (var i = 0; i < songs.length; i++) {
      var it = songs[i];
      if (!it || it.id == null || !it.name) continue;
      mapped.push({
        id: String(it.id), title: fixText(it.name),
        artist: fixText((it.ar || it.artists || []).map(function (a) { return a && a.name; }).filter(Boolean).join(' ')),
        album: fixText((it.al || it.album || {}).name || ''), duration: Number(it.dt || it.duration || 0) / 1000, isrc: it.isrc || ''
      });
      back.push(it);
    }
    var found = pick(track, mapped);
    if (!found.length) return null;
    var id = String(found[0].item.id);
    for (var j = 0; j < back.length; j++) if (String(back[j].id) === id) return back[j];
    return null;
  }
  function metingPlan(br) {
    return br === 128 ? [128, 320, 999, 128] : br === 320 ? [320, 128, 999, 320] : [999, 128, 320, 999];
  }
  function metingUrl(id, br) {
    return METING + '?' + query({ server: 'netease', type: 'url', id: id, br: br });
  }
  function locationOf(r) {
    if (!r) return '';
    if (r.error) return '';
    var loc = hdr(r, 'location');
    if ((r.status === 301 || r.status === 302 || r.status === 303 || r.status === 307 || r.status === 308) && /^https:\/\//i.test(loc)) return loc;
    return '';
  }
  // Meting ID→URL cache: the same NetEase ID does not repeat the redirect request.
  // Short TTL; a stale URL that fails the probe is dropped and resolved again.
  var metingCache = {}, METING_TTL = 5 * 60 * 1000, METING_STORE = 'nc_meting_url_v1', metingLoaded = false;
  function loadMeting() {
    if (metingLoaded) return;
    metingLoaded = true;
    try {
      var v = myspoti.storage.get(METING_STORE), now = Date.now();
      if (v && typeof v === 'object' && Object.prototype.toString.call(v) !== '[object Array]') {
        Object.keys(v).forEach(function (k) {
          var e = v[k];
          if (e && now - Number(e.at) >= 0 && now - Number(e.at) <= METING_TTL && e.urls && e.urls.length) metingCache[k] = e;
        });
      }
    } catch (ignored) {}
  }
  function saveMeting() {
    try {
      var now = Date.now(), keys = Object.keys(metingCache).filter(function (k) {
        var e = metingCache[k], age = now - Number(e && e.at || 0);
        return e && age >= 0 && age <= METING_TTL;
      });
      keys.sort(function (a, b) { return Number(metingCache[a].at) - Number(metingCache[b].at); });
      while (keys.length > 24) delete metingCache[keys.shift()];
      var out = {};
      keys.forEach(function (k) { out[k] = metingCache[k]; });
      myspoti.storage.set(METING_STORE, out);
    } catch (ignored) {}
  }
  function metingCacheKey(id, br) { return String(id) + '|' + String(br); }
  function metingCached(id, br) {
    loadMeting();
    var e = metingCache[metingCacheKey(id, br)], now = Date.now();
    if (!e || now - Number(e.at) < 0 || now - Number(e.at) > METING_TTL || !e.urls || !e.urls.length) return null;
    return e.urls.slice(0);
  }
  function metingRemember(id, br, list) {
    loadMeting();
    metingCache[metingCacheKey(id, br)] = { at: Date.now(), urls: list.slice(0, 4) };
    saveMeting();
  }
  function metingForget(id, br) {
    loadMeting();
    delete metingCache[metingCacheKey(id, br)];
    saveMeting();
  }
  function metingResolve(id, br, deadline, lossy, noCache) {
    if (cooled('meting')) return null;
    if (!noCache) {
      var hit = metingCached(id, br);
      if (hit) return hit;
    }
    var plan = metingPlan(br);
    var urls = plan.map(function (b) { return metingUrl(id, b); });
    var answers = [];
    var left = deadline - Date.now();
    if (left < 1500) return null;
    var laneMs = Math.max(1500, Math.min(2200, Math.floor(left / 2)));
    if (hasFeature('http.all') && typeof myspoti.http.all === 'function') {
      try {
        answers = myspoti.http.all(urls.map(function (u) {
          return { url: u, headers: { 'User-Agent': UA, 'Accept': '*/*' }, timeout: laneMs };
        }));
      } catch (e) { answers = []; }
    }
    if (!answers || !answers.length) {
      for (var z = 0; z < urls.length; z++) {
        if (deadline - Date.now() < 800) break;
        try { answers.push(myspoti.http.get(urls[z], { timeout: laneMs, headers: { 'User-Agent': UA, 'Accept': '*/*' } })); }
        catch (e2) { answers.push(null); }
      }
    }
    var list = [];
    for (var j = 0; j < answers.length; j++) {
      var loc = locationOf(answers[j]);
      if (loc) list.push({ url: loc, br: plan[j] });
      else if (answers[j] && answers[j].ok && /audio\//i.test(hdr(answers[j], 'content-type'))) list.push({ url: urls[j], br: plan[j] });
    }
    if (!list.length) {
      // All Meting answers without network (timeout / 0 / 5xx): rest Meting for two minutes.
      var badNet = 0;
      for (var bn = 0; bn < answers.length; bn++) {
        var an = answers[bn];
        if (!an || an.error || Number(an.status) === 0 || Number(an.status) >= 500) badNet++;
      }
      if (answers.length && badNet === answers.length) coolDown('meting', 120000);
      return null;
    }
    list.sort(function (a, b) {
      if (lossy) {
        var rank = function (v) { return v === 320 ? 0 : v === 128 ? 1 : 2; };
        return rank(a.br) - rank(b.br);
      }
      return b.br - a.br;
    });
    metingRemember(id, br, list);
    return list;
  }
  function metingTry(list, track, deadline, lossy) {
    for (var i = 0; i < list.length && deadline - Date.now() > 700; i++) {
      var probe = probeFile(list[i].url, track, deadline);
      if (!probe) continue;
      var codec = probe.codec || (list[i].br === 999 ? 'flac' : 'mp3');
      if (lossy && codec === 'flac' && list[i].br === 999 && list.length > 1) continue;
      var out = {
        url: list[i].url, codec: codec, format: codec, provider: 'NetEase (Meting)',
        isrcMatched: false, expiresInMs: 6 * 60 * 1000
      };
      if (probe.bitDepth) out.bitDepth = probe.bitDepth;
      if (probe.sampleRate) out.sampleRate = probe.sampleRate;
      if (probe.bytes > 0) out.sizeHint = probe.bytes;
      var dur = Number(track.durationMs || 0);
      if (dur > 0) out.durationMs = Math.round(dur);
      saveRec(track, out);
      return out;
    }
    return null;
  }
  function fallbackNetEase(lossy, track, deadline, neData) {
    var q = queryOf(track);
    if (!q) return null;
    var data = neData;
    if (data === undefined) {
      var r = httpJson(NE_SEARCH + '?' + query({ s: q, type: 1, limit: 5, offset: 0 }), deadline,
        { 'Referer': 'https://music.163.com/' }, 4000);
      data = r.data;
    }
    var songs = data && data.result && data.result.songs;
    if (!songs || !songs.length) return null;
    var best = pickNe(songs, track);
    if (!best) return null;
    var br = lossy ? 320 : 999;
    var list = metingResolve(best.id, br, deadline, lossy);
    var out = list ? metingTry(list, track, deadline, lossy) : null;
    if (!out && metingCached(best.id, br)) {
      // The cached redirect may have expired: resolve once more without the cache.
      metingForget(best.id, br);
      if (deadline - Date.now() > 1500) {
        var live = metingResolve(best.id, br, deadline, lossy, true);
        if (live) out = metingTry(live, track, deadline, lossy);
      }
    }
    return out || null;
  }
  function fallbackGd(track, deadline, gdData) {
    if (gdHeld()) return null;
    if (deadline - Date.now() < 2500) return null;
    var items = gdData;
    if (items === undefined) {
      var q = queryOf(track);
      if (!q) return null;
      var s = httpJson(GD_BASE + '?' + query({ types: 'search', source: 'netease', name: q, count: 10, pages: 1 }), deadline, null, 6000);
      if (s.status >= 500 || s.status === 0) { coolDown('gd', 300000); return null; }
      items = s.data;
    }
    if (Object.prototype.toString.call(items) !== '[object Array]' || !items.length) return null;
    var best = null, bestScore = 0;
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (!it || !it.id || !it.name) continue;
      var mapped = { id: String(it.id), title: fixText(it.name), artist: fixText((it.artist || []).join(' ')), album: fixText(it.album || ''), duration: 0, isrc: '' };
      var ev = NALIVY_CORE_MATCH.relay.evaluate(mapped, track);
      if (ev && ev.score >= 55 && ev.score > bestScore) { bestScore = ev.score; best = it; }
    }
    if (!best) return null;
    if (deadline - Date.now() < 1500) return null;
    var u = httpJson(GD_BASE + '?' + query({ types: 'url', source: 'netease', id: best.url_id || best.id, br: 999 }), deadline, null, 6000);
    if (u.status >= 500 || u.status === 0) { coolDown('gd', 300000); return null; }
    var d = u.data;
    if (!d || !d.url) return null;
    var probe = probeFile(d.url, track, deadline);
    if (!probe) return null;
    var codec = probe.codec || (/\.flac(\?|$)/i.test(d.url) ? 'flac' : 'mp3');
    var out = { url: d.url, codec: codec, format: codec, provider: 'GD Studio · NetEase', isrcMatched: false, expiresInMs: 6 * 60 * 1000 };
    if (probe.bitDepth) out.bitDepth = probe.bitDepth;
    if (probe.sampleRate) out.sampleRate = probe.sampleRate;
    if (probe.bytes > 0) out.sizeHint = probe.bytes;
    if (Number(track.durationMs || 0) > 0) out.durationMs = Math.round(Number(track.durationMs));
    saveRec(track, out);
    return out;
  }
  // Monochrome (same Tidal catalogue as Tido) used by Tido-Bridge-Revera as fallback.
  function monoSearch(q, deadline) {
    for (var i = 0; i < MONO_BASES.length; i++) {
      var base = MONO_BASES[i];
      if (cooled('mono:' + base) || deadline - Date.now() < 1200) continue;
      var r = httpJson(base + '/search/tracks?' + query({ q: q, limit: 12 }), deadline, null, 2000);
      if (r.status === 401 || r.status === 403 || r.status === 429 || r.status >= 500 || r.status === 0) {
        coolDown('mono:' + base, 300000); continue;
      }
      if (!r.data) continue;
      return { base: base, tracks: Object.prototype.toString.call(r.data.tracks) === '[object Array]' ? r.data.tracks : [] };
    }
    return null;
  }
  function monoResolve(track, deadline, prefetched) {
    if (cooled('mono')) return null;
    if (deadline - Date.now() < 900) return null;
    var res = null;
    if (prefetched) {
      if (prefetched.tracks && prefetched.tracks.length) res = prefetched;
      else if (clean(track.isrc) && deadline - Date.now() > 2200) res = monoSearch(clean(track.isrc), deadline);
    } else {
      res = monoSearch(queryOf(track), deadline);
      if (!res && clean(track.isrc)) res = monoSearch(clean(track.isrc), deadline);
    }
    if (!res || !res.tracks.length) return null;
    var wantIsrc = clean(track.isrc).toUpperCase(), match = null;
    if (wantIsrc) {
      for (var i = 0; i < res.tracks.length; i++) {
        if (String(res.tracks[i].isrc || '').toUpperCase() === wantIsrc && res.tracks[i].playable !== false) { match = res.tracks[i]; break; }
      }
    }
    if (!match) {
      var mapped = res.tracks.map(function (it) {
        return {
          id: String(it.id || it.trackId || ''), title: String(it.title || ''),
          artist: (it.artistNames || []).join(' '), album: '',
          duration: Math.round((Number(it.duration) || 0) / 1000), isrc: it.isrc || ''
        };
      }).filter(function (it) { return it.id && it.title; });
      var found = pick(track, mapped);
      if (found.length) {
        var fid = String(found[0].item.id);
        for (var k = 0; k < mapped.length; k++) if (mapped[k].id === fid) { match = res.tracks[k] || null; break; }
      }
    }
    if (!match || !match.trackId) return null;
    var url = res.base + '/track/' + encodeURIComponent(match.trackId);
    if (deadline - Date.now() < 900) return null;
    var head = request(url, deadline, { 'Range': 'bytes=0-63', 'Accept': '*/*' }, 1500);
    if (!head) return null;
    if (head.status === 401 || head.status === 403) { coolDown('mono', 600000); return null; }
    if (head.status !== 206 && head.status !== 200) return null;
    var body = typeof head.body === 'string' ? head.body : '';
    var info = flacInfo(body);
    var codec = info ? 'flac' : (body.substring(4, 8) === 'ftyp' ? 'aac' : '');
    if (!codec) return null;
    // Slow hosts (tracks.monochrome.st) cap each connection below what a hi-res FLAC needs:
    // refuse an address that would stall the player instead of returning it.
    var crHead = hdr(head, 'content-range'), mtHead = /\/(\d+)\s*$/.exec(crHead);
    var totalBytes = mtHead ? Number(mtHead[1]) : Number(hdr(head, 'content-length') || 0);
    if (slowHostRefuse(url, totalBytes, track, info)) {
      try { myspoti.log('[NC-TIDO] skip slow host codec=' + codec + ' bytes=' + (totalBytes || 0)); } catch (ignored) {}
      return null;
    }
    var out = {
      url: url, codec: codec, format: codec, provider: 'Monochrome',
      isrcMatched: !!(wantIsrc && String(match.isrc || '').toUpperCase() === wantIsrc),
      expiresInMs: 10 * 60 * 1000
    };
    if (info) { out.bitDepth = info.bitDepth; out.sampleRate = info.sampleRate; }
    if (Number(track.durationMs || 0) > 0) out.durationMs = Math.round(Number(track.durationMs));
    saveRec(track, out);
    return out;
  }
  // First-stage fallback searches (NetEase, Monochrome, GD Studio): one http.all batch when
  // the host supports it, so the slowest search does not add to the others' time.
  function fallbackPrefetch(track, lossy, deadline) {
    if (!(hasFeature('http.all') && typeof myspoti.http.all === 'function')) return null;
    var left = deadline - Date.now();
    if (left < 1500) return null;
    var q = queryOf(track);
    if (!q) return null;
    var reqs = [], meta = [];
    var laneMs = Math.max(1400, Math.min(2400, Math.floor(left / 2)));
    function add(kind, base, url, headers, ms) {
      reqs.push({
        url: url, headers: Object.assign({ 'User-Agent': UA }, headers || {}),
        timeout: Math.max(1200, Math.min(ms, laneMs))
      });
      meta.push({ kind: kind, base: base });
    }
    if (!cooled('ne:' + NE_SEARCH)) {
      add('ne', '', NE_SEARCH + '?' + query({ s: q, type: 1, limit: 5, offset: 0 }), { 'Referer': 'https://music.163.com/' }, 3000);
    }
    for (var i = 0; i < MONO_BASES.length; i++) {
      var mb = MONO_BASES[i];
      if (cooled('mono:' + mb)) continue;
      add('mono', mb, mb + '/search/tracks?' + query({ q: q, limit: 12 }), null, 2000);
      break;
    }
    if (!lossy && !gdHeld()) {
      add('gd', '', GD_BASE + '?' + query({ types: 'search', source: 'netease', name: q, count: 10, pages: 1 }), null, 3000);
    }
    if (reqs.length < 2) return null;
    var answers;
    try { answers = myspoti.http.all(reqs); } catch (e) { return null; }
    if (!answers || !answers.length) return null;
    function jsonOf(r) {
      if (!r || r.error || r.ok === false) return null;
      var st = Number(r.status) || 0;
      if (st >= 400 || st === 0) return null;
      try {
        var v = typeof r.json === 'function' ? r.json() : (typeof r.body === 'string' ? JSON.parse(r.body) : r.body);
        return v && typeof v === 'object' ? v : null;
      } catch (e) { return null; }
    }
    var out = {};
    for (var j = 0; j < meta.length; j++) {
      var m = meta[j], ans = answers[j];
      if (m.kind === 'ne') out.ne = jsonOf(ans);
      else if (m.kind === 'gd') {
        var gst = Number(ans && ans.status) || 0;
        if (gst >= 500 || gst === 0) coolDown('gd', 300000);
        var g = jsonOf(ans);
        out.gd = Object.prototype.toString.call(g) === '[object Array]' ? g : null;
      } else if (m.kind === 'mono') {
        var st = Number(ans && ans.status) || 0;
        if (st === 401 || st === 403 || st === 429 || st >= 500 || st === 0) coolDown('mono:' + m.base, 300000);
        var d = jsonOf(ans);
        out.mono = { base: m.base, tracks: d && Object.prototype.toString.call(d.tracks) === '[object Array]' ? d.tracks : [] };
      }
    }
    return out;
  }
  // Monochrome caps each connection: hi-res or high-bitrate FLAC is refused on that host.
  var SLOW_HOSTS = /(?:^|\.)monochrome\.st$/i, SLOW_HOST_MAX_KBPS = 2400;
  function slowHostRefuse(url, bytes, track, info) {
    var m = /^https:\/\/([^/?#]+)/i.exec(String(url || ''));
    if (!m || !SLOW_HOSTS.test(m[1].toLowerCase())) return false;
    if (info && (Number(info.bitDepth) > 16 || Number(info.sampleRate) > 48000)) return true;
    var total = Number(bytes) || 0, dur = Number(track && track.durationMs || 0) / 1000;
    if (!(total > 0) || !(dur > 1)) return false;
    return total * 8 / 1000 / dur > SLOW_HOST_MAX_KBPS;
  }
  function resolveTido(cfg, track, deadline) {
    var key = 'tido:' + cfg.base;
    var lossy = cfg.lossy === true;
    var rec = cachedRec(track, lossy);
    if (rec) return rec;
    // Rest for the whole Tido lane after a failed pass with the Tido host itself in outage:
    // with every fallback dead the lane only costs 1-3 s on each song.
    // Host outage: only the Tido manifest request is skipped (coolDown(key)). The fallbacks
    // (NetEase/Meting, Monochrome, GD Studio) still answer FLAC when Tido is 403, as
    // Tido-Bridge-Revera does. Rest them 60 s (not 5 min) only when a whole pass failed.
    if (cooled('tido-rest')) {
      try { myspoti.log('[NC-TIDO] result=miss ms=0 reason=rest'); } catch (ignored) {}
      return null;
    }
    var _tmissKey = 'tido_miss_v1';
    var _ttrackId = (tidyTitle(track.title) + '|' + firstArtist(track) + '|' + Number(track.durationMs || 0)).toLowerCase();
    if (!(track && track._nalivyRefresh === true)) {
      try { var _tmm = myspoti.storage.get(_tmissKey) || {}; if (Number(_tmm[_ttrackId]) > Date.now()) return null; } catch (ignored) {}
    }
    var tidoStart = Date.now();
    // 1) Tido manifest endpoint, when it is not cooling down.
    if (!cooled(key)) {
      var q = queryOf(track);
      if (q || clean(track.isrc)) {
        var search = httpJson(cfg.base + '/search?' + query({
          q: q || clean(track.isrc), quality: cfg.tiers[0], exactQuality: 'false',
          videosEnabled: 'false', hideExplicit: 'false'
        }), deadline, null, 2500);
        if (!search.data || !search.data.tracks) {
          // Only a real outage (403, 429, 5xx, no answer) sets Tido aside; a valid
          // catalogue without a match is a normal miss and must not arm a cooldown.
          var st = Number(search.status) || 0;
          if (st === 403 || st === 429 || st >= 500 || st === 0) {
            coolDown(key, coolAfter(st, search, 300000));
          }
        } else {
          var matches = pick(track, search.data.tracks);
          for (var m = 0; m < matches.length && m < 3 && deadline - Date.now() > 900; m++) {
            for (var i = 0; i < cfg.tiers.length && deadline - Date.now() > 900; i++) {
              var stream = httpJson(cfg.base + '/stream/' + encodeURIComponent(matches[m].item.id) + '?' + query({
                quality: cfg.tiers[i], exactQuality: 'false', videosEnabled: 'false', hideExplicit: 'false'
              }), deadline, null, 2500);
              if (stream.status === 429) { coolDown(key, coolAfter(429, stream)); return null; }
              if (!stream.data) continue;
              var media = mediaFrom(cfg.provider, stream.data, matches[m], track);
              if (media) return media;
            }
          }
        }
      }
    }
    // 2) Fallbacks from Tido-Bridge-Revera 1.3.1: NetEase direct + Meting first (fast, ~1.6-2.7 s),
    //    then Monochrome, then GD Studio. Meting is the fastest HQ source, so try it before Monochrome.
    if (deadline - Date.now() < 600) { if (cooled(key)) coolDown('tido-rest', 60000); return null; }
    // Run the NetEase, Monochrome and GD searches together when the host supports http.all.
    // First Available skips that speculative batch and asks each fallback only if needed.
    var prefetched = firstAvailable() ? null : fallbackPrefetch(track, lossy, deadline);
    var ne = fallbackNetEase(lossy, track, deadline, prefetched ? prefetched.ne : undefined);
    if (ne) {
      try { myspoti.log('[NC-TIDO] result=found via=netease-meting ms=' + (Date.now() - tidoStart)); } catch (ignored) {}
      return ne;
    }
    if (deadline - Date.now() < 600) { if (cooled(key)) coolDown('tido-rest', 60000); try { myspoti.log('[NC-TIDO] result=miss ms=' + (Date.now() - tidoStart) + ' reason=budget'); } catch (ignored) {} return null; }
    var mono = monoResolve(track, deadline, prefetched ? prefetched.mono : null);
    if (mono) {
      try { myspoti.log('[NC-TIDO] result=found via=monochrome ms=' + (Date.now() - tidoStart)); } catch (ignored) {}
      return mono;
    }
    if (!lossy) {
      var gd = fallbackGd(track, deadline, prefetched ? prefetched.gd : undefined);
      if (gd) { try { myspoti.log('[NC-TIDO] result=found via=gdstudio ms=' + (Date.now() - tidoStart)); } catch (ignored) {} return gd; }
    }
    try { var _tmm2 = myspoti.storage.get(_tmissKey) || {}; _tmm2[_ttrackId] = Date.now() + 60000; myspoti.storage.set(_tmissKey, _tmm2); } catch (ignored) {}
    if (cooled(key)) coolDown('tido-rest', 60000);
    try { myspoti.log('[NC-TIDO] result=miss ms=' + (Date.now() - tidoStart) + (cooled(key) ? ' host-outage' : '')); } catch (ignored) {}
    return null;
  }
  /* ── Neptune (Nalivy Neptune): FLAC + MP3 catalog of TheNewGessiko / Nayelina.
     catalog.json is public (~27 KB) at https://thenewgessiko.duckdns.org/flac/catalog.json.
     The lane answers only for those artists; every other track is an instant miss (no network). */
  var NEPTUNE_ROOT = 'https://thenewgessiko.duckdns.org/';
  var NEPTUNE_CATALOG = NEPTUNE_ROOT + 'flac/catalog.json';
  var NEPTUNE_ARTIST_KEYS = { 'thenewgessiko': 1, 'nayelina': 1, 'the profh3t': 1 };
  var NEPTUNE_CACHE = { at: 0, list: null };
  var NEPTUNE_STORE = 'nc_neptune_catalog_v1', NEPTUNE_MEM_MS = 600000, NEPTUNE_DISK_MS = 43200000;
  function neptuneSlim(list) {
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var it = list[i];
      if (!it || !it.title) continue;
      var url = it.url || (it.streams && it.streams.flac);
      if (!url) continue;
      out.push([String(it.isrc || ''), String(it.title || ''), String(it.artist || it.albumArtist || ''), String(url),
        Number(it.duration || 0) || 0, Number(it.bitDepth || 0) || 0, Number(it.sampleRate || 0) || 0]);
    }
    return out;
  }
  function neptuneWider(rows) {
    var out = [];
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (!r || r.length < 4) continue;
      out.push({ isrc: r[0], title: r[1], artist: r[2], url: r[3], duration: r[4], bitDepth: r[5], sampleRate: r[6] });
    }
    return out;
  }
  function neptuneStored() {
    try {
      var v = myspoti.storage.get(NEPTUNE_STORE), now = Date.now();
      if (v && v.rows && now - Number(v.at || 0) >= 0 && now - Number(v.at || 0) <= NEPTUNE_DISK_MS) {
        var list = neptuneWider(v.rows);
        if (list.length) return { at: Number(v.at), list: list };
      }
    } catch (ignored) {}
    return null;
  }
  function neptuneKey(s) {
    return fixText(String(s == null ? '' : s)).toLowerCase().normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '').replace(/['\u2019]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  }
  function neptuneWanted(track) {
    var raw = [artistText(track && track.artists), track && track.artist].filter(Boolean).join(',');
    return String(raw).split(/[,&/]|\bfeat\.?\b|\bft\.?\b|\bwith\b|\bx\b/i).map(neptuneKey).filter(Boolean);
  }
  // Catalog: memory (10 min), then a small compact copy in storage (12 h), then the public JSON.
  // A short network failure still uses the stored copy: the Neptune tracks keep playing.
  function neptuneCatalog(deadline) {
    var now = Date.now();
    if (NEPTUNE_CACHE.list && now - NEPTUNE_CACHE.at < NEPTUNE_MEM_MS) return NEPTUNE_CACHE.list;
    var stored = neptuneStored();
    if (stored && now - stored.at < NEPTUNE_MEM_MS) { NEPTUNE_CACHE.list = stored.list; NEPTUNE_CACHE.at = stored.at; return stored.list; }
    var left = deadline - Date.now() - 600;
    if (left >= 1000) {
      var res = httpJson(NEPTUNE_CATALOG, deadline, null, Math.min(3500, left));
      if (res && Object.prototype.toString.call(res.data) === '[object Array]') {
        NEPTUNE_CACHE.list = res.data;
        NEPTUNE_CACHE.at = Date.now();
        try { myspoti.storage.set(NEPTUNE_STORE, { at: NEPTUNE_CACHE.at, rows: neptuneSlim(res.data) }); } catch (ignored) {}
        return res.data;
      }
      try { myspoti.log('[NC-NEPTUNE] catalog miss http=' + (res ? res.status : 0) + ' left_ms=' + left); } catch (ignored) {}
    }
    if (stored) { NEPTUNE_CACHE.list = stored.list; NEPTUNE_CACHE.at = stored.at; return stored.list; }
    return null;
  }
  function neptuneUrl(u) {
    var s = String(u || '');
    return /^https:\/\/thenewgessiko\.duckdns\.org\/flac\/[A-Z]{2}[A-Z0-9]{3}[0-9]{7}\.flac$/.test(s) ? s : '';
  }
  function resolveNeptune(track, deadline) {
    var t0 = Date.now();
    if (!track || !track.title) return null;
    var wanted = neptuneWanted(track);
    var inCatalog = false;
    for (var wa = 0; wa < wanted.length; wa++) if (NEPTUNE_ARTIST_KEYS[wanted[wa]]) inCatalog = true;
    if (!inCatalog) {
      try { myspoti.log('[NC-NEPTUNE] result=miss artist-not-in-catalog ms=' + (Date.now() - t0)); } catch (ignored) {}
      return null;
    }
    var list = neptuneCatalog(deadline);
    if (!list) {
      try { myspoti.log('[NC-NEPTUNE] result=miss catalog-unavailable ms=' + (Date.now() - t0)); } catch (ignored) {}
      return null;
    }
    var wantIsrc = clean(track.isrc).toUpperCase();
    var wantTitle = neptuneKey(track.title);
    var wantDur = Number(track.durationMs || 0) || 0;
    var best = null, bestScore = -1;
    for (var i = 0; i < list.length; i++) {
      var it = list[i];
      if (!it || !it.title) continue;
      var url = neptuneUrl(it.url || (it.streams && it.streams.flac));
      if (!url) continue;
      var isrcSame = !!(wantIsrc && String(it.isrc || '').toUpperCase() === wantIsrc);
      if (!isrcSame) {
        if (neptuneKey(it.title) !== wantTitle) continue;
        var ca = String(it.artist || it.albumArtist || '').split(/[,&/]|\bfeat\.?\b|\bft\.?\b/i).map(neptuneKey);
        if (!ca.some(function (n) { return wanted.indexOf(n) >= 0; })) continue;
        var dur = Number(it.duration || 0) || 0;
        if (wantDur > 0 && dur > 0 && Math.abs(dur - wantDur) > 6000) continue;
      }
      var score = (isrcSame ? 4 : 0) + (wantDur > 0 && Number(it.duration) > 0 && Math.abs(Number(it.duration) - wantDur) <= 1500 ? 2 : 0);
      if (score > bestScore) { bestScore = score; best = it; }
    }
    if (!best) {
      try { myspoti.log('[NC-NEPTUNE] result=miss no-match ms=' + (Date.now() - t0)); } catch (ignored) {}
      return null;
    }
    var media = { url: neptuneUrl(best.url || (best.streams && best.streams.flac)), codec: 'flac', format: 'flac', provider: 'Nalivy Neptune', isrcMatched: bestScore >= 4 };
    var depth = Number(best.bitDepth || 0), rate = Number(best.sampleRate || 0);
    if (depth >= 8 && depth <= 32) media.bitDepth = Math.round(depth);
    if (rate >= 8000 && rate <= 768000) media.sampleRate = Math.round(rate);
    if (Number(best.duration) > 0) media.durationMs = Math.round(Number(best.duration));
    try { myspoti.log('[NC-NEPTUNE] result=found ms=' + (Date.now() - t0) + ' isrc=' + (media.isrcMatched ? '1' : '0')); } catch (ignored) {}
    return media;
  }
  /* ── Warm-up at start-up: one parallel probe batch in the status hook ──────────────
     The host calls status in the background when the extension starts (5 s budget).
     One batch there warms the connections and sets the same cooldowns the lanes use,
     so the first song does not pay an 8 s Qobuz timeout or a 3.8 s Tido outage.
     A slow Qobuz (the API often needs 4-8 s) is not rested as a host: the caller only
     moves its lanes behind the lossy ones for 60 s. */
  var WARM_DONE = false;
  function warm(flags) {
    flags = flags || {};
    if (WARM_DONE) return null;
    WARM_DONE = true;
    if (!(hasFeature('http.all') && typeof myspoti.http.all === 'function')) return { log: 'skip no-http.all', slow: [], coldStart: true };
    var t0 = Date.now(), reqs = [], kinds = [];
    function add(kind, url, ms) {
      reqs.push({ url: url, headers: { 'User-Agent': UA, 'Accept': 'application/json' }, timeout: ms });
      kinds.push(kind);
    }
    if (flags.qobuz) add('qobuz', QOBUZ_HQ.base + '/search?' + query({ q: 'warmup', limit: 1 }), 8000);
    if (flags.tido) add('tido', TIDO_HQ.base + '/search?' + query({ q: 'warmup', quality: 'HIRES', exactQuality: 'false', videosEnabled: 'false', hideExplicit: 'false' }), 2500);
    if (flags.netease) add('netease', NE_SEARCH + '?' + query({ s: 'warmup', type: 1, limit: 1, offset: 0 }), 2000);
    if (flags.neptune) add('neptune', NEPTUNE_CATALOG, 2000);
    if (!reqs.length) return { log: 'skip no-sources', slow: [], coldStart: true };
    var answers = [];
    try {
      if (reqs.length === 1) {
        var one = myspoti.http.get(reqs[0].url, { headers: reqs[0].headers, timeout: reqs[0].timeout });
        answers = [one];
      } else {
        answers = myspoti.http.all(reqs) || [];
      }
    } catch (e) { answers = []; }
    var now = Date.now(), rows = [], slow = [], qKey = 'qobuz:' + String(QOBUZ_HQ.base).replace(/^(https?:\/\/[^/]+).*$/, '$1'), tKey = 'tido:' + TIDO_HQ.base;
    var statusByKind = {};
    for (var i = 0; i < kinds.length; i++) {
      var kind = kinds[i], r = answers[i], st = Number(r && (r.status || r.statusCode)) || 0;
      var ok = !!(r && !r.error && r.ok !== false && st >= 200 && st < 400);
      statusByKind[kind] = { ok: ok, st: st, r: r };
      rows.push(kind + '=' + (ok ? String(st) : (st ? 'http' + st : 'timeout')));
    }
    // Cold start: if no probe answered, the device/network is not ready yet. Do not
    // mark lanes as bad or cool hosts down on a cold start: the next song would lose
    // the FLAC lanes (Qobuz/Tido) for nothing.
    var anyOk = Object.keys(statusByKind).some(function (k) { return statusByKind[k].ok; });
    Object.keys(statusByKind).forEach(function (kind) {
      var info = statusByKind[kind], st = info.st, r = info.r, ok = info.ok;
      // A host that returned no HTTP status (pure timeout) during a cold start
      // (no probe answered) is not trusted: do not cool it down or mark it bad.
      var hostAnswered = (st > 0) || anyOk;
      if (!hostAnswered) return;
      if (kind === 'qobuz') {
          if (st === 429) coolDown(qKey, coolAfter(429, r, 60000));
          else if (st === 401 || st === 403 || st >= 500) coolDown(qKey, 45000);
          else if (!ok && st > 0) { slow.push('qobuz-hq'); slow.push('qobuz-lossy'); }
        } else if (kind === 'tido') {
          if (!ok) { coolDown(tKey, st === 429 ? coolAfter(429, r, 300000) : 300000); slow.push('tido-hq'); }
        } else if (kind === 'neptune' && ok) {
          try {
            var body = typeof r.json === 'function' ? r.json() : (typeof r.body === 'string' ? JSON.parse(r.body) : r.body);
            if (Object.prototype.toString.call(body) === '[object Array]') {
              NEPTUNE_CACHE.list = body; NEPTUNE_CACHE.at = now;
              try { myspoti.storage.set(NEPTUNE_STORE, { at: now, rows: neptuneSlim(body) }); } catch (ignored) {}
            }
          } catch (ignored) {}
        }
      });
    return { log: 'took=' + (Date.now() - t0) + 'ms ' + rows.join(' ') + (anyOk ? '' : ' cold-start'), slow: slow, coldStart: !anyOk };
  }
  return {
    neptune: function (track, deadline) { return resolveNeptune(track, deadline); },
    qobuzHq: function (track, deadline) { return resolveQobuz(QOBUZ_HQ, track, deadline); },
    qobuzLossy: function (track, deadline) { return resolveQobuz(QOBUZ_LOSSY, track, deadline); },
    tidoHq: function (track, deadline) { return resolveTido(TIDO_HQ, track, deadline); },
    tidoLossy: function (track, deadline) { return resolveTido(TIDO_LOSSY, track, deadline); },
    warm: warm
  };
})();

/* ── Nalivy Core layer: Qobuz/Tido bridges (HQ FLAC + lossy), NetEase (HQ FLAC + lossy),
 *    JioSaavn (lossy AAC/MP3), YTM and YTV (lossy AAC/OPUS). Arcod is its own extension
 *    (nalivy.arcod, host arcod.xyz) and is NOT called here.
 *
 *    Modules:
 *      NC_SETTINGS  settings readers (toggles, engine choice, legacy "quality")
 *      NC_NET       network state (metered / Wi-Fi) read from the host adapter
 *      NC_ENGINES   three modes: Nuvola Adaptive, Nuvola HQ, Nuvola Lossy
 *      NC_CACHE     short-lived song address cache (bounded, expiry aware)
 *      NC_QUEUE     Smart Queue (Gastone): rolling 1+2 look-ahead
 *      NC_HOOKS     audio-source, download-source and status
 *      NC_EVENTS    queue / setting listeners
 * ─────────────────────────────────────────────────────────────────────────────────── */
(function () {
  'use strict';

  /* ── NC_SETTINGS ─────────────────────────────────────────────────────────────────── */
  function settingRaw(key, fallback) {
    try {
      var v = myspoti.settings.get(key);
      if (v === undefined || v === null || v === '') return fallback;
      return v;
    } catch (ignored) { return fallback; }
  }
  function settingOn(key, fallback) {
    var v = settingRaw(key, null);
    if (v === null) return fallback;
    if (v === true || v === 1) return true;
    var s = String(v).toLowerCase();
    if (s === 'true' || s === '1' || s === 'on' || s === 'yes') return true;
    if (s === 'false' || s === '0' || s === 'off' || s === 'no') return false;
    return fallback;
  }
  function logLine(text) {
    try { myspoti.log('[Nalivy Core] ' + String(text).slice(0, 200)); } catch (ignored) {}
  }

  /* ── NC_NET · network state from the generic host adapter ─────────────────────────── */
  // The host exposes myspoti.network.metered (true on mobile data, false on Wi-Fi).
  function isMetered() {
    try { if (myspoti.network && typeof myspoti.network.metered === 'boolean') return myspoti.network.metered; } catch (ignored) {}
    try { if (myspoti.extension && myspoti.extension.metered === true) return true; } catch (ignored) {}
    return false;
  }

  /* ── NC_ENGINES ──────────────────────────────────────────────────────────────────── */
  var NC_ENGINES = (function () {
    // Every lane is one of the approved sources:
    //   qobuz-hq     -> Qobuz HQ FLAC (hi-res 24 / hi-res / lossless)
    //   qobuz-lossy  -> Qobuz lossy MP3 320
    //   tido-hq      -> Tido HQ FLAC (Hi-Res / lossless; NetEase/Meting + Monochrome fallbacks)
    //   tido-lossy   -> Tido lossy AAC/MP3
    //   netease-hq   -> NetEase HQ FLAC
    //   netease-lossy-> NetEase lossy AAC/MP3
    //   jiosaavn     -> lossy AAC/MP3
    //   youtube      -> YTM / YTV lossy AAC and OPUS
    // Three modes only:
    //   Nuvola Adaptive -> Wi-Fi: HQ (FLAC first); mobile data: Lossy only.
    //   Nuvola HQ       -> always FLAC first (Hi-Res); lossy only as rescue after the HQ window.
    //   Nuvola Lossy    -> lossy only, never FLAC.
    // NC_LANE_RANK records real latencies and moves the lane that worked to the front.
    // Fastest lanes first: Neptune is an instant miss for artists outside its catalog,
    // NetEase FLAC answers in ~0.5-2 s, Qobuz FLAC needs 6-9 s, Tido is slow/unstable.
    // Lossy rescue: JioSaavn answers in ~0.5-1.5 s, then NetEase, Qobuz, YouTube, Tido.
    var HQ_ORDER = ['neptune', 'netease-hq', 'qobuz-hq', 'tido-hq', 'jiosaavn', 'netease-lossy', 'qobuz-lossy', 'youtube', 'tido-lossy'];
    var LOSSY_ORDER = ['jiosaavn', 'netease-lossy', 'qobuz-lossy', 'youtube', 'tido-lossy'];
    var HQ_LANES = { 'neptune': true, 'qobuz-hq': true, 'tido-hq': true, 'netease-hq': true };
    var ENGINES = {
      adaptive: {
        key: 'adaptive', label: 'Nuvola Adaptive',
        order: HQ_ORDER,
        budget: 18000, aheadBudget: 12000, saveData: false, hqWindow: 15000
      },
      hq: {
        key: 'hq', label: 'Nuvola HQ',
        order: HQ_ORDER,
        budget: 18000, aheadBudget: 12000, saveData: false, hqWindow: 16000
      },
      lossy: {
        key: 'lossy', label: 'Nuvola Lossy',
        order: LOSSY_ORDER,
        budget: 12000, aheadBudget: 8000, saveData: false, hqWindow: 0
      },
      colibri: {
        key: 'lossy', label: 'Colibrì',
        order: LOSSY_ORDER,
        budget: 12000, aheadBudget: 8000, saveData: true, hqWindow: 0
      }
    };
    var DEFAULT_CAPS = {
      neptune: 3500,
      'qobuz-hq': 12000, 'qobuz-lossy': 5000, 'tido-hq': 7000, 'tido-lossy': 4000,
      'netease-hq': 4000, 'netease-lossy': 3500, jiosaavn: 3000, youtube: 6000
    };
    var ENGINE_CAPS = {
      lossy: { 'qobuz-lossy': 6000, 'tido-lossy': 5000, 'netease-lossy': 5000, jiosaavn: 4500, youtube: 9000 }
    };

    // Old names stay valid: "Nuvola Smart" -> Adaptive, "Tigro · HQ" -> HQ,
    // "Whale · ricerca estesa" and "Colibrì · risparmio dati" -> Lossy.
    function normalize(value) {
      var s = String(value == null ? '' : value).toLowerCase();
      if (!s) return '';
      if (s.indexOf('lossy') >= 0 || s.indexOf('whale') >= 0 || s.indexOf('colibr') >= 0 || s.indexOf('risparm') >= 0) return 'lossy';
      if (s.indexOf('tigro') >= 0 || s.indexOf('hq') >= 0 || s.indexOf('hires') >= 0 || s.indexOf('hi-res') >= 0 || s.indexOf('lossless') >= 0 || s.indexOf('flac') >= 0) return 'hq';
      if (s.indexOf('smart') >= 0 || s.indexOf('adapt') >= 0 || s.indexOf('auto') >= 0 || s.indexOf('nuvola') >= 0) return 'adaptive';
      return '';
    }
    function baseEngine(value) {
      var key = normalize(value);
      if (key) return key;
      var q = String(settingRaw('quality', 'auto')).toLowerCase();
      if (q.indexOf('lossy') >= 0 || q.indexOf('small') >= 0) return 'lossy';
      if (q.indexOf('hq') >= 0 || q.indexOf('hi') >= 0 || q.indexOf('flac') >= 0 || q === 'cd') return 'hq';
      return 'adaptive';
    }
    // Nuvola Adaptive follows the network only when adaptiveSwitch is on (default on):
    // Wi-Fi = HQ (FLAC first), mobile data = Lossy. With adaptiveSwitch off it is HQ.
    // Colibrì is the lossy data saver (old engine key, now selectable again).
    function current() {
      var raw = String(settingRaw('engine', ''));
      var key = baseEngine(raw);
      if (key === 'adaptive') return (settingOn('adaptiveSwitch', true) && isMetered()) ? ENGINES.lossy : ENGINES.hq;
      if (key === 'lossy' && /colibr/i.test(raw)) return ENGINES.colibri;
      return ENGINES[key] || ENGINES.hq;
    }
    function laneCap(lane, engine) {
      if (engine && ENGINE_CAPS[engine.key] && ENGINE_CAPS[engine.key][lane] != null) {
        return ENGINE_CAPS[engine.key][lane];
      }
      return DEFAULT_CAPS[lane] || 6000;
    }
    // Data saver (old Colibrì engine keys, kept for cache compatibility) asks NetEase for the
    // smaller lossy variant.
    function neteaseSaver(engine) {
      return !!(engine && engine.saveData);
    }
    function isHqLane(lane) { return HQ_LANES[lane] === true; }
    // The host sends the real deadline of the call (picked song: 8 s, ahead: 8-15 s,
    // foreground: 45 s). A lane must never work past it: the call would be cut and the
    // answer lost. Keep a small guard for the handoff back to the host.
    function deadlineFor(track, start, budget) {
      var end = start + budget;
      try {
        var host = Number(track && track._nalivyAudioDeadline);
        if (host > 0 && host < end) end = host - 250;
        var left = Number(track && track._nalivyAudioBudgetMs);
        if (left > 0 && start + left - 250 < end) end = start + left - 250;
      } catch (ignored) {}
      return Math.max(start, end);
    }
    return {
      current: current, normalize: normalize, laneCap: laneCap, neteaseSaver: neteaseSaver, isHqLane: isHqLane,
      deadlineFor: deadlineFor, isMetered: isMetered,
      keys: ['adaptive', 'hq', 'lossy', 'colibri']
    };
  })();

  /* ── NC_CACHE ────────────────────────────────────────────────────────────────────── */
  var NC_CACHE = (function () {
    var STORE_KEY = 'nc_audio_cache_v2';
    var TTL_MS = 30 * 60 * 1000;   // longest life of a cached address
    var LOSSY_HQ_MS = 2 * 60 * 1000; // a lossy answer in an HQ engine: short life only
    var MAX_ENTRIES = 100;         // bounded store: 100 entries, least-recently-used eviction
    var MIN_LEFT_MS = 5000;        // do not hand out an address about to expire
    var mem = null;

    function enabled() { return settingOn('cacheSongs', true); }
    function load() {
      if (mem) return mem;
      mem = {};
      try {
        var v = myspoti.storage.get(STORE_KEY);
        if (v && typeof v === 'object' && Object.prototype.toString.call(v) !== '[object Array]') mem = v;
      } catch (ignored) {}
      return mem;
    }
    function fresh(entry, now) {
      return !!(entry && entry.answer && entry.answer.url && Number(entry.expiresAt) > now + MIN_LEFT_MS);
    }
    function prune(now) {
      var rows = load();
      Object.keys(rows).forEach(function (k) { if (!fresh(rows[k], now)) delete rows[k]; });
      return rows;
    }
    function save(rows) {
      var now = Date.now(), keys = Object.keys(rows);
      if (keys.length > MAX_ENTRIES) {
        keys.sort(function (a, b) { return Number(rows[a].at || 0) - Number(rows[b].at || 0); });
        while (keys.length > MAX_ENTRIES) delete rows[keys.shift()];
      }
      try { myspoti.storage.set(STORE_KEY, rows); }
      catch (full) {
        // Storage is 512 KB in all: keep only the newest half and try once more.
        var keep = Object.keys(rows).sort(function (a, b) { return Number(rows[b].at || 0) - Number(rows[a].at || 0); }).slice(0, 8);
        var slim = {};
        keep.forEach(function (k) { slim[k] = rows[k]; });
        mem = slim;
        try { myspoti.storage.set(STORE_KEY, slim); } catch (ignored) {}
      }
    }
    function identity(track) {
      return [
        norm(track.title), norm(track.artist || track.artists),
        Math.round(Number(track.durationMs || 0) / 1000), norm(track.isrc)
      ].join('|');
    }
    // A cached address is valid only for the same enabled sources: turning a source
    // off must not keep serving its cached answer.
    function sourceMask() {
      return ['qobuz', 'tido', 'netease', 'jiosaavn', 'ytm', 'ytv'].map(function (name) {
        var key = 'enable_' + name;
        return settingOn(key, true) ? '1' : '0';
      }).join('');
    }
    function keyFor(track, engineKey) {
      var raw = identity(track) + '|' + engineKey + '|' + sourceMask();
      try { return myspoti.util.sha1(raw); } catch (ignored) { return raw; }
    }
    function get(track, engineKey) {
      if (!enabled()) return null;
      var now = Date.now(), rows = prune(now), entry = rows[keyFor(track, engineKey)];
      if (!fresh(entry, now)) return null;
      // Least-recently-used eviction: a hit makes the entry the newest one.
      entry.at = now;
      var out = {}, src = entry.answer;
      Object.keys(src).forEach(function (p) { if (p !== 'expiresInMs') out[p] = src[p]; });
      out.expiresInMs = Math.max(0, Math.round(Number(entry.expiresAt) - now));
      return out;
    }
    function put(track, engineKey, answer) {
      if (!enabled() || !answer || !answer.url) return;
      var now = Date.now(), life = TTL_MS;
      if (answer.expiresInMs != null && isFinite(Number(answer.expiresInMs))) {
        life = Math.min(TTL_MS, Math.max(0, Number(answer.expiresInMs) - 4000));
      }
      // In an HQ engine a lossy answer (AAC/MP3/Opus) is only a rescue for this moment: do not
      // keep it 30 minutes, or a song that should play FLAC (e.g. Nalivy Neptune) replays lossy.
      if (engineKey === 'hq' && String(answer.codec || '') !== 'flac') life = Math.min(life, LOSSY_HQ_MS);
      if (life <= MIN_LEFT_MS) return;
      var rows = prune(now), copy = {};
      Object.keys(answer).forEach(function (p) { if (p !== 'expiresInMs') copy[p] = answer[p]; });
      rows[keyFor(track, engineKey)] = { at: now, expiresAt: now + life, answer: copy };
      // A lookup never rewrites the store: only a new answer saves it.
      save(rows);
    }
    function clear() {
      mem = {};
      try { myspoti.storage.remove(STORE_KEY); } catch (ignored) {}
    }
    function count() { return Object.keys(prune(Date.now())).length; }
    return { get: get, put: put, clear: clear, count: count, enabled: enabled, MAX: MAX_ENTRIES };
  })();

  /* ── NC_QUEUE · Smart Queue (Gastone, rolling 1+2) ────────────────────────────────── */
  var NC_QUEUE = (function () {
    var AHEAD = 3;      // at most three upcoming songs are tracked/warmed
    var next = [];      // [{ uri, title, artist }]
    function enabled() { return settingOn('smartQueue', true); }
    function keyOf(t) {
      return String((t && (t.uri || t.id)) || '') + '|' + norm(t && t.title) + '|' + norm(t && t.artist);
    }
    function setNext(list) {
      var out = [];
      if (Object.prototype.toString.call(list) === '[object Array]') {
        for (var i = 0; i < list.length && out.length < AHEAD; i++) {
          var t = list[i];
          if (!t || (!t.uri && !t.title)) continue;
          out.push({ uri: String(t.uri || ''), title: String(t.title || ''), artist: String(t.artist || '') });
        }
      }
      next = out;
    }
    function allowAhead() { return enabled(); }
    function upcoming() { return next.slice(0); }
    function depth() { return enabled() ? next.length : 0; }
    return { setNext: setNext, allowAhead: allowAhead, upcoming: upcoming, depth: depth, enabled: enabled, AHEAD: AHEAD };
  })();

  /* ── NC_LANE_RANK · smart lane order inside one engine ───────────────────────────── */
  // The engine order is the base. A lane that just answered moves to the front of that order
  // (a working HQ lane is tried first on the next song); a lane that just failed moves behind
  // the untried ones for a short while. It never drops a lane from the engine order.
  var NC_LANE_RANK = (function () {
    var good = [], bad = {}, BAD_MS = 90000, SLOW_BAD_MS = 180000, MAX_GOOD = 4;
    var STORE_KEY = 'nc_lane_bad_v1', loaded = false;
    // A lane that just failed stays aside also after a restart (short TTL, bounded).
    function loadBad() {
      if (loaded) return;
      loaded = true;
      try {
        var v = myspoti.storage.get(STORE_KEY), now = Date.now();
        if (v && typeof v === 'object' && Object.prototype.toString.call(v) !== '[object Array]') {
          Object.keys(v).forEach(function (k) {
            var until = Number(v[k]);
            if (until > now && until <= now + SLOW_BAD_MS) bad[k] = until;
          });
        }
      } catch (ignored) {}
    }
    function saveBad() {
      try {
        var now = Date.now(), keys = Object.keys(bad).filter(function (k) { return bad[k] > now; });
        keys.sort(function (a, b) { return bad[a] - bad[b]; });
        var out = {};
        keys.slice(-12).forEach(function (k) { out[k] = bad[k]; });
        myspoti.storage.set(STORE_KEY, out);
      } catch (ignored) {}
    }
    // Expected lane time (ms) before a real measurement exists.
    var SPEED = { neptune: 1500, 'netease-hq': 2500, 'qobuz-hq': 8000, 'tido-hq': 6500,
      jiosaavn: 1500, 'netease-lossy': 3000, 'qobuz-lossy': 4500, youtube: 5000, 'tido-lossy': 5000 };
    function order(lanes) {
      loadBad();
      var now = Date.now(), goodMs = {};
      good.forEach(function (g) { goodMs[g.lane] = g.ms; });
      // HQ-first engines keep HQ lanes ahead of lossy ones, but a lane that just failed
      // (full cap used) moves behind EVERY fresh lane, lossy rescue included: a dead or
      // timing-out Qobuz (8-10 s) must not hold the lossy answer back for 90-180 s.
      var hqFirst = lanes.length > 0 && NC_ENGINES.isHqLane(lanes[0]) === true;
      function kind(l) { var hq = NC_ENGINES.isHqLane(l) === true; return hqFirst ? (hq ? 0 : 1) : (hq ? 1 : 0); }
      // Fastest lanes in front: measured lane time when the lane answered, the expected
      // time otherwise. A slow lane that answered once (Qobuz at 7 s) no longer jumps
      // ahead of a fast untried lane (NetEase at 2.5 s); a failed lane stays behind.
      function isBad(l) { return !!(bad[l] && bad[l] > now); }
      function eta(l) { return goodMs[l] != null ? goodMs[l] : (SPEED[l] || 3000); }
      return lanes.slice().sort(function (a, b) {
        var ba = isBad(a) ? 1 : 0, bb = isBad(b) ? 1 : 0;
        if (ba !== bb) return ba - bb;
        var ka = kind(a), kb = kind(b);
        if (ka !== kb) return ka - kb;
        var ea = eta(a), eb = eta(b);
        if (ea !== eb) return ea - eb;
        return lanes.indexOf(a) - lanes.indexOf(b);
      });
    }
    function found(lane, ms) {
      var n = Math.max(1, Math.round(Number(ms) || 1));
      good = [{ lane: lane, ms: n }].concat(good.filter(function (g) { return g.lane !== lane; })).slice(0, MAX_GOOD);
      delete bad[lane];
    }
    function failed(lane, slow, ttlMs) {
      good = good.filter(function (g) { return g.lane !== lane; });
      var ttl = Number(ttlMs) > 0 ? Number(ttlMs) : (slow ? SLOW_BAD_MS : BAD_MS);
      bad[lane] = Date.now() + ttl;
      saveBad();
    }
    function reset() { good = []; bad = {}; saveBad(); }
    return { order: order, found: found, failed: failed, reset: reset };
  })();

  /* ── NC_ADAPT · adaptive lane timeouts ──────────────────────────────────────────── */
  // Real lane times drive the next call's cap: a lane that answers fast gets a shorter
  // window; a lane that keeps failing fails faster (never below 1.5 s, never above its cap).
  var NC_ADAPT = (function () {
    var STORE_KEY = 'nc_lane_latency_v1', loaded = false, stats = {};
    var MAX_AGE = 10 * 60 * 1000, MAX_ENTRIES = 12;
    // HQ lanes need a useful minimum too. The NetEase FLAC lane reserves 1500 ms of its
    // deadline for the stream URL: 4000 ms leaves 2500 ms for the catalogue search (cold
    // catalogues need ~2 s). With a cap of 2450 ms (one failure) the catalogue search
    // got 950 ms, timed out, counted as a second failure (cap 1750 ms) and then answered
    // BUDGET_EXHAUSTED with no request at all, so JioSaavn AAC played where NetEase FLAC
    // exists. Qobuz needs its 6-9 s window; Tido needs its host + fallback time.
    var LANE_FLOOR = { jiosaavn: 2400, youtube: 3200, 'netease-lossy': 2000, 'tido-lossy': 2400, 'qobuz-lossy': 3000,
      'netease-hq': 4000, 'qobuz-hq': 10000, 'tido-hq': 4000 };
    function load() {
      if (loaded) return;
      loaded = true;
      try {
        var v = myspoti.storage.get(STORE_KEY), now = Date.now();
        if (v && typeof v === 'object' && Object.prototype.toString.call(v) !== '[object Array]') {
          Object.keys(v).forEach(function (k) {
            var s = v[k], age = now - Number(s && s.at || 0);
            if (s && age >= 0 && age <= MAX_AGE) stats[k] = s;
          });
        }
      } catch (ignored) {}
    }
    function save() {
      try {
        var now = Date.now(), keys = Object.keys(stats).filter(function (k) {
          var age = now - Number(stats[k].at || 0); return age >= 0 && age <= MAX_AGE;
        });
        keys.sort(function (a, b) { return Number(stats[a].at) - Number(stats[b].at); });
        while (keys.length > MAX_ENTRIES) delete stats[keys.shift()];
        var out = {};
        keys.forEach(function (k) { out[k] = stats[k]; });
        myspoti.storage.set(STORE_KEY, out);
      } catch (ignored) {}
    }
    function observe(lane, ms, ok) {
      load();
      var s = stats[lane] || { ms: 0, fail: 0, at: 0 };
      var took = Math.max(1, Math.round(Number(ms) || 1));
      if (ok) {
        s.ms = s.ms > 0 ? Math.round(s.ms * 0.6 + took * 0.4) : took;
        s.fail = 0;
      } else {
        s.fail = Math.min(6, (Number(s.fail) || 0) + 1);
      }
      s.at = Date.now();
      stats[lane] = s;
      save();
    }
    function cap(lane, base) {
      load();
      var s = stats[lane], now = Date.now();
      if (!s || now - Number(s.at || 0) > MAX_AGE || now < Number(s.at || 0) - 60000) return base;
      var out = base;
      if (s.ms > 0 && !(s.fail > 0)) out = Math.min(base, Math.max(1800, Math.round(s.ms * 2 + 1200)));
      if (s.fail > 0) out = Math.min(out, Math.max(1500, Math.round(base * (s.fail >= 2 ? 0.5 : 0.7))));
      // Never shrink a lane below the time its own admission check needs: JioSaavn asks
      // for 2000 ms and YouTube returns null under 1600 ms, so a learned small cap made
      // those lanes answer instantly with "budget" for 10 minutes.
      return Math.max(LANE_FLOOR[lane] || 900, out);
    }
    function reset() { stats = {}; save(); }
    return { observe: observe, cap: cap, reset: reset };
  })();

  /* ── NC_RECENT · in-flight / recent request dedup ───────────────────────────────── */
  // Hosts run script calls one at a time. A Smart Queue ahead call and the playback call
  // for the same track can still arrive back to back: keep the last answer (or miss) for
  // a few seconds and reuse it instead of running every lane twice.
  var NC_RECENT = (function () {
    var map = {}, TTL_MS = 6000, MAX = 16;
    function key(track, engineKey) {
      return [engineKey, norm(track.title), norm(track.artist || track.artists),
        Math.round(Number(track.durationMs || 0) / 1000), norm(track.isrc), String(track.uri || '')].join('|');
    }
    function get(k, now) {
      var e = map[k];
      if (!e || now - e.at < 0 || now - e.at > TTL_MS) return undefined;
      return e.answer;
    }
    function put(k, answer, now) {
      map[k] = { at: now, answer: answer };
      var keys = Object.keys(map);
      if (keys.length > MAX) {
        keys.sort(function (a, b) { return map[a].at - map[b].at; });
        while (keys.length > MAX) delete map[keys.shift()];
      }
      return answer;
    }
    function clear() { map = {}; }
    return { key: key, get: get, put: put, clear: clear, TTL: TTL_MS };
  })();

  /* ── NC_DIAG · compact diagnostics ──────────────────────────────────────────────── */
  // Bounded ring for the current call: lane, hit/miss, ms and provider only. No URL,
  // token, query or track text; written to the log only when debugLogs is on.
  var NC_DIAG = (function () {
    var rows = [], MAX = 12;
    function clear() { rows = []; }
    function lane(name, ok, ms, extra) {
      var tag = String(extra || '').replace(/[^a-z0-9_.-]/gi, '').slice(0, 16);
      rows.push(String(name) + '=' + (ok ? 'ok' : 'miss') + ':' + Math.max(0, Math.round(Number(ms) || 0)) + (tag ? ':' + tag : ''));
      if (rows.length > MAX) rows.shift();
    }
    function report() { return rows.join(' '); }
    return { clear: clear, lane: lane, report: report };
  })();

  /* ── NC_HOOKS · lanes ────────────────────────────────────────────────────────────── */
  function codecOf(media) {
    var f = String((media && (media.codec || media.format)) || '').toLowerCase();
    if (f === 'flac') return 'flac';
    if (f === 'mp3' || f === 'mpeg') return 'mp3';
    if (f === 'aac' || f === 'm4a' || f === 'mp4' || f === 'mp4-container') return 'aac';
    if (f === 'opus') return 'opus';
    return '';
  }
  // A lane answers only with its own codec class: HQ lanes give FLAC, lossy lanes give
  // MP3/AAC/Opus. An HQ lane that answers MP3 (or a lossy lane that answers FLAC) is a miss,
  // not a winner, as in Aura (HQ605 / ECO admission).
  function laneCodecOk(lane, media) {
    var codec = codecOf(media);
    if (!codec) return false;
    if (NC_ENGINES.isHqLane(lane)) return codec === 'flac';
    return codec !== 'flac';
  }
  var FALLBACK_HINT = { eco_jio: 'jiosaavn', eco_netease: 'netease-lossy' };
  function neteaseResolve(track, compressedOnly, deadline, forDownload, saveData) {
    if (!settingOn('enable_netease', true)) return null;
    var _nmissKey = 'netease_miss_v1';
    var _ntrackId = (norm(track.title) + '|' + norm(track.artist || track.artists) + '|' + Number(track.durationMs || 0) + '|' + (compressedOnly ? 'c' : 'h')).toLowerCase();
    if (!(track && track._nalivyRefresh === true)) {
      try { var _nmm = myspoti.storage.get(_nmissKey) || {}; if (Number(_nmm[_ntrackId]) > Date.now()) return null; } catch (ignored) {}
    }
    try {
      var _nres = NETEASE_FAST.resolve(track, !!forDownload, !!compressedOnly, !!saveData, deadline);
      if (!_nres) {
        try { var _nmm2 = myspoti.storage.get(_nmissKey) || {}; _nmm2[_ntrackId] = Date.now() + 60000; myspoti.storage.set(_nmissKey, _nmm2); } catch (ignored) {}
      }
      return _nres;
    } catch (e) { logLine('netease: ' + String(e).slice(0, 90)); return null; }
  }
  function jioResolve(track, deadline) {
    if (!settingOn('enable_jiosaavn', true)) return null;
    try {
      return NC_JIOSAAVN.resolve(track, deadline, false, {});
    } catch (e) { logLine('jiosaavn: ' + String(e).slice(0, 90)); return null; }
  }
  // YTV exact ID: no metadata search. Ahead calls are refused by the YTV resolver
  // itself, so the layer asks the exact path on a foreground view of the track.
  // This runs near the end of the song (just-in-time prefetch) and the 60 s link
  // cache keeps the next link ready until the song starts.
  function ytvExact(track, budget, ahead) {
    if (typeof NC_YTM.resolveVideoExact !== 'function' || budget < 4100) return null;
    if (!ahead) return NC_YTM.resolveVideoExact(track, budget);
    var copy = {};
    Object.keys(track).forEach(function (k) { copy[k] = track[k]; });
    copy.ahead = false;
    return NC_YTM.resolveVideoExact(copy, budget);
  }
  function youtubeResolve(track, deadline) {
    if (typeof NC_YTM === 'undefined' || !NC_YTM) return null;
    var remaining = deadline - Date.now();
    if (remaining < 1600) return null;
    var budget = Math.min(remaining, 11000);
    var uri = String(track && track.uri || '');
    var ahead = track && track.ahead === true;
    try {
      if (/^youtube:video:/.test(uri)) {
        if (!settingOn('enable_ytv', true)) return null;
        // A direct video ID always tries the exact path first.
        var exact = ytvExact(track, budget, ahead);
        if (exact) return exact;
        // The metadata search costs one more round trip plus probes: foreground only.
        if (ahead) return null;
        if (typeof NC_YTM.resolveVideo === 'function' && budget >= 4100) {
          return NC_YTM.resolveVideo(track, budget);
        }
        return null;
      }
      if (!settingOn('enable_ytm', true)) return null;
      return NC_YTM.resolve(track, budget, false);
    } catch (e) { logLine('youtube: ' + String(e).slice(0, 90)); return null; }
  }
  var SOURCE_NAME = {
    'neptune': 'Nalivy Neptune',
    'qobuz-hq': 'Qobuz', 'qobuz-lossy': 'Qobuz', 'tido-hq': 'Tido', 'tido-lossy': 'Tido',
    'netease-hq': 'NetEase', 'netease-lossy': 'NetEase',
    'jiosaavn': 'JioSaavn', 'youtube': 'YouTube'
  };
  // A source turned off in the settings leaves the lane order: it can never answer and
  // must not take a slice of the time budget.
  function laneEnabled(lane) {
    if (lane === 'neptune') return settingOn('enable_neptune', true);
    if (lane === 'qobuz-hq' || lane === 'qobuz-lossy') return settingOn('enable_qobuz', true);
    if (lane === 'tido-hq' || lane === 'tido-lossy') return settingOn('enable_tido', true);
    if (lane === 'netease-hq' || lane === 'netease-lossy') return settingOn('enable_netease', true);
    if (lane === 'jiosaavn') return settingOn('enable_jiosaavn', true);
    if (lane === 'youtube') return settingOn('enable_ytm', true) || settingOn('enable_ytv', true);
    return false;
  }
  function runLane(lane, track, till, forDownload, engine) {
    if (till - Date.now() < 400) return null;
    if (lane === 'neptune') return settingOn('enable_neptune', true) ? NC_BRIDGES.neptune(track, till) : null;
    if (lane === 'qobuz-hq') return settingOn('enable_qobuz', true) ? NC_BRIDGES.qobuzHq(track, till) : null;
    if (lane === 'qobuz-lossy') return settingOn('enable_qobuz', true) ? NC_BRIDGES.qobuzLossy(track, till) : null;
    if (lane === 'tido-hq') return settingOn('enable_tido', true) ? NC_BRIDGES.tidoHq(track, till) : null;
    if (lane === 'tido-lossy') return settingOn('enable_tido', true) ? NC_BRIDGES.tidoLossy(track, till) : null;
    if (lane === 'netease-hq') return neteaseResolve(track, false, till, forDownload, false);
    if (lane === 'netease-lossy') {
      return neteaseResolve(track, true, till, forDownload, !forDownload && NC_ENGINES.neteaseSaver(engine));
    }
    if (lane === 'jiosaavn') return jioResolve(track, till);
    if (lane === 'youtube') return youtubeResolve(track, till);
    return null;
  }

  /* ── NC_HOOKS · answer shaping ───────────────────────────────────────────────────── */
  function toAudioAnswer(media, lane) {
    if (!media || !/^https?:\/\//i.test(String(media.url || ''))) return null;
    var codec = codecOf(media);
    var out = { url: String(media.url) };
    if (media.headers && typeof media.headers === 'object') out.headers = media.headers;
    if (media.expiresInMs != null && isFinite(Number(media.expiresInMs))) out.expiresInMs = Math.max(0, Math.round(Number(media.expiresInMs)));
    if (media.mimeType) out.mimeType = String(media.mimeType);
    else if (codec === 'flac') out.mimeType = 'audio/flac';
    else if (codec === 'mp3') out.mimeType = 'audio/mpeg';
    else if (codec === 'aac') out.mimeType = 'audio/mp4';
    else if (codec === 'opus') out.mimeType = 'audio/webm';
    if (codec) out.codec = codec;
    if (codec && media.bitDepth !== undefined && media.bitDepth !== null) {
      var bits = Number(media.bitDepth);
      if (bits >= 8 && bits <= 32) out.bitDepth = bits;
    }
    if (codec && media.sampleRate !== undefined && media.sampleRate !== null) {
      var rate = Number(media.sampleRate);
      if (rate >= 8000 && rate <= 768000) out.sampleRate = rate;
    }
    if (!codec) out.source = String(media.source || media.provider || SOURCE_NAME[lane] || 'Nalivy Core').slice(0, 80);
    var dur = Number(media.durationMs || media.duration || 0);
    if (dur > 0) out.durationMs = Math.round(dur);
    return out;
  }
  function toDownloadFile(media, lane) {
    if (!media || !/^https?:\/\//i.test(String(media.url || ''))) return null;
    var codec = codecOf(media);
    var format = '';
    if (media.format === 'flac') format = 'flac';
    else if (media.format === 'dash-flac') format = 'dash-flac';
    else if (codec === 'mp3') format = 'mp3';
    else if (codec === 'aac') format = 'm4a';
    if (!format) return null;
    var file = {
      url: String(media.url),
      format: format,
      provider: String(media.provider || SOURCE_NAME[lane] || 'Nalivy Core').slice(0, 40)
    };
    if (media.headers && typeof media.headers === 'object') file.headers = media.headers;
    if (media.bitDepth && Number(media.bitDepth) >= 8 && Number(media.bitDepth) <= 32) file.bitDepth = Number(media.bitDepth);
    if (media.sampleRate && Number(media.sampleRate) >= 8000 && Number(media.sampleRate) <= 768000) file.sampleRate = Number(media.sampleRate);
    if (media.sizeHint && Number(media.sizeHint) > 0) file.sizeHint = Number(media.sizeHint);
    if (media.isrcMatched === true) file.isrcMatched = true;
    return file;
  }

  /* ── NC_HOOKS · audio-source ─────────────────────────────────────────────────────── */
  // Echo/Neptune helper (optional hook): real track length from one YouTube Music search.
  // Hosts that do not allow extra hooks ignore the registration.
  try {
    myspoti.provide('yt-durations', function (payload) {
      try {
        if (typeof NC_YTM === 'undefined' || !NC_YTM || typeof NC_YTM.lookup !== 'function') return null;
        return NC_YTM.lookup(payload || {}, Number(payload && payload.budgetMs) || 2200);
      } catch (ignored) { return null; }
    });
  } catch (ignored) {}
  myspoti.provide('audio-source', function (track) {
    if (!track || !track.title) return null;
    var start = Date.now();
    var engine = NC_ENGINES.current();
    var ahead = track.ahead === true;
    NC_DIAG.clear();

    // Smart Queue (Gastone): ahead calls are the pre-fetch of the next queue songs.
    // When Smart Queue is off, the next song is only resolved when it really plays.
    // Colibrì (data saver) never speculates early; it only accepts the call near the
    // end of the song (flag _nalivyJustInTime from the player).
    if (ahead && !NC_QUEUE.allowAhead()) return null;
    if (ahead && engine.saveData && track._nalivyJustInTime !== true) return null;

    // A refresh (the player refused the previous address) must never get the same URL.
    var cached = track._nalivyRefresh === true ? null : NC_CACHE.get(track, engine.key);
    if (cached) {
      NC_DEV_WRITE('[NC-CACHE] hit engine=' + engine.key + ' ahead=' + ahead + ' left_ms=' + cached.expiresInMs);
      NC_DEV_WRITE('[NC-DIAG] engine=' + engine.key + ' ahead=' + ahead + ' result=cache');
      return cached;
    }
    // Same track asked again right away (ahead prefetch + playback): reuse the last result.
    // An ahead call of an HQ-first engine tries HQ lanes only, so its miss is not a real
    // answer for the playback call: never reuse it there.
    var recentKey = track._nalivyRefresh === true || (ahead && !engine.saveData) ? '' : NC_RECENT.key(track, engine.key);
    if (recentKey) {
      var recent = NC_RECENT.get(recentKey, Date.now());
      if (recent !== undefined) {
        NC_DEV_WRITE('[NC-DEDUP] reuse ' + (recent ? 'hit' : 'miss') + ' engine=' + engine.key + ' ahead=' + ahead);
        NC_DEV_WRITE('[NC-DIAG] engine=' + engine.key + ' ahead=' + ahead + ' result=dedup');
        return recent;
      }
    }

    var deadline = NC_ENGINES.deadlineFor(track, start, ahead ? engine.aheadBudget : engine.budget);
    // Optional host/lane order (e.g. Echo): an explicit list respected as given, limited to
    // the lanes of the current engine; the other lanes of the engine follow in default order.
    var hintOrder = null;
    try {
      var rawOrder = String(settingRaw('laneOrder', '') || '');
      if (rawOrder) {
        var picked = [];
        rawOrder.split(',').forEach(function (l) {
          l = l.replace(/^\s+|\s+$/g, '');
          if (l && engine.order.indexOf(l) >= 0 && picked.indexOf(l) < 0) picked.push(l);
        });
        if (picked.length) {
          engine.order.forEach(function (l) { if (picked.indexOf(l) < 0) picked.push(l); });
          hintOrder = picked;
        }
      }
    } catch (ignored) {}
    // The host order (Echo) is the base; the lane rank still moves the fastest lane in front.
    var order = NC_LANE_RANK.order(hintOrder || engine.order).filter(laneEnabled);
    // Ahead calls (Smart Queue) of an HQ-first engine warm HQ lanes only: a speculative lossy
    // answer must not take the place of the FLAC the foreground call can still find.
    // A lossy engine keeps its lossy order for ahead calls too.
    if (ahead && !engine.saveData && NC_ENGINES.isHqLane(order[0] || '')) {
      order = order.filter(function (l) { return NC_ENGINES.isHqLane(l); });
    }
    // The host remembers the lossy lane that last opened with stable playback.
    if (!NC_ENGINES.isHqLane(order[0] || '')) {
      var hinted = FALLBACK_HINT[String(track._nalivyFallbackLane || '')];
      if (hinted && order.indexOf(hinted) > 0) {
        order = [hinted].concat(order.filter(function (l) { return l !== hinted; }));
      }
    }
    // HQ modes give the FLAC/Hi-Res lanes a bounded window; lossy lanes run after it.
    // Keep a small slice of the call budget for the lossy lanes: when the song has no
    // FLAC (or the catalogue match fails) it must still play in AAC/MP3. The slice is
    // one lossy lane only: a big reserve steals time from the FLAC lanes (Qobuz can
    // answer in 7-9 s), and then a song with FLAC falls back to lossy for nothing.
    var lossyLeft = 0;
    for (var c = 0; c < order.length; c++) if (!NC_ENGINES.isHqLane(order[c])) lossyLeft++;
    var total = Math.max(0, deadline - start);
    var lossyReserve = 0;
    if (engine.hqWindow > 0 && lossyLeft > 0) {
      lossyReserve = Math.min(3800, Math.max(2600, Math.round(total * 0.22)));
      lossyReserve = Math.min(lossyReserve, Math.max(0, total - 2600));
    }
    // Useful minimum time for each lossy lane (search + stream).
    var lossyMin = { 'netease-lossy': 2600, 'jiosaavn': 2400, 'qobuz-lossy': 4800, 'youtube': 3200, 'tido-lossy': 2500 };
    var skippedLossy = [];
    var windowEnd = engine.hqWindow > 0 ? Math.min(deadline - lossyReserve, start + engine.hqWindow) : deadline;
    var lanesTried = 0;
    var laneTimes = [];
    for (var i = 0; i < order.length; i++) {
      if (deadline - Date.now() < 800) break;
      var lane = order[i];
      var hqLane = NC_ENGINES.isHqLane(lane);
      lanesTried++;
      // Lanes of the same class still to try, this one included.
      var sameLeft = 0;
      for (var r = i; r < order.length; r++) if (NC_ENGINES.isHqLane(order[r]) === hqLane) sameLeft++;
      var limit = hqLane ? windowEnd : deadline;
      var cap = NC_ADAPT.cap(lane, NC_ENGINES.laneCap(lane, engine));
      var till = Math.min(limit, Date.now() + cap);
      var left = limit - Date.now();
      if (hqLane && sameLeft > 1) {
        // Keep a slice of the HQ window for the HQ lanes that come after this one: a slow
        // lane (Qobuz answers in 5-9 s) must not starve the faster FLAC lanes (NetEase,
        // Tido), especially when the host gives a short budget for a picked song.
        // 900 ms per later HQ lane, and at least 2200 ms for this lane when the window allows:
        // with a short picked-song budget the first lane (Neptune, then Qobuz) still gets a
        // real slice instead of a 900 ms stub that cannot finish.
        var reserve = Math.min((sameLeft - 1) * 900, Math.max(0, left - 2200));
        till = Math.min(till, limit - reserve);
      }
      if (!hqLane && sameLeft > 1) {
        // Lossy rescue: keep the useful minimum of the lossy lanes that come next, so a
        // slow lane does not eat the slice of the lanes behind it and every enabled
        // lane gets a real attempt.
        var laterMin = 0;
        for (var r2 = i + 1; r2 < order.length; r2++) {
          if (!NC_ENGINES.isHqLane(order[r2])) laterMin += lossyMin[order[r2]] || 2000;
        }
        var share = Math.max(1400, left - laterMin);
        // A slice far below what this lane needs cannot finish: keep the time for the
        // lanes behind it.
        if (share < (lossyMin[lane] || 1800) - 600) { skippedLossy.push(lane); laneTimes.push(lane + ':skip'); continue; }
        till = Math.min(till, Date.now() + Math.min(cap, share));
      }
      var slice = till - Date.now();
      // No time left in the window: skip the lane without marking it as failed.
      if (slice < 800) { if (!hqLane) skippedLossy.push(lane); laneTimes.push(lane + ':skip'); continue; }
      var laneStart = Date.now();
      var media = runLane(lane, track, till, false, engine);
      if (media && !laneCodecOk(lane, media)) {
        NC_DEV_WRITE('[NC-CODEC] engine=' + engine.key + ' lane=' + lane + ' rejected codec=' + (codecOf(media) || '?'));
        media = null;
      }
      var answer = toAudioAnswer(media, lane);
      laneTimes.push(lane + ':' + (Date.now() - laneStart));
      if (!answer) {
        NC_DIAG.lane(lane, false, Date.now() - laneStart, '');
        // Only a lane that really used its full cap is marked down; a fast miss (catalogue
        // miss, artist not in the catalog) or a slice cut by the HQ window or by a reserve
        // is not a real failure. Measuring the real time keeps the HQ lanes in front: before,
        // the allotted slice was compared with the cap, so every fast miss (Neptune 1 ms,
        // NetEase 2 s) rested the lane and after one song all HQ lanes fell behind lossy.
        var used = Date.now() - laneStart;
        if (used >= cap - 400 || !hqLane) NC_ADAPT.observe(lane, used, false);
        // A Qobuz transport timeout ends at ~8 s, below its 10 s cap: a slow miss rests
        // the lane 3 minutes, so the next song does not wait for it again.
        if (used >= cap - 400 || (lane === 'qobuz-hq' && used >= 4500)) NC_LANE_RANK.failed(lane, used >= 4000);
        continue;
      }
      NC_ADAPT.observe(lane, Date.now() - laneStart, true);
      NC_LANE_RANK.found(lane, Date.now() - start);
      NC_DIAG.lane(lane, true, Date.now() - laneStart, (media && media.provider) || '');
      NC_CACHE.put(track, engine.key, answer);
      if (recentKey) NC_RECENT.put(recentKey, answer, Date.now());
      // Quality first: a lossy win tries the HQ lanes once more with the remaining budget
      // and upgrades to FLAC if one answers. Mirrors Nalivy Combine "Quality first".
      if (!hqLane && settingOn('qualityFirst', true) && deadline - Date.now() >= 4000) {
        var upgraded = null, upgradedLane = '';
        var probeEnd = Math.min(deadline, Date.now() + 7000);
        var hqCandidates = ['neptune', 'netease-hq', 'qobuz-hq', 'tido-hq'];
        for (var qi = 0; qi < hqCandidates.length; qi++) {
          var qlane = hqCandidates[qi];
          if (!laneEnabled(qlane)) continue;
          if (probeEnd - Date.now() < 2000) break;
          var qcap = NC_ADAPT.cap(qlane, NC_ENGINES.laneCap(qlane, engine));
          var qtill = Math.min(probeEnd, Math.min(deadline, Date.now() + qcap));
          if (qtill - Date.now() < 1500) continue;
          var qstart = Date.now();
          var qmedia = runLane(qlane, track, qtill, false, engine);
          if (qmedia && !laneCodecOk(qlane, qmedia)) qmedia = null;
          var qans = toAudioAnswer(qmedia, qlane);
          laneTimes.push(qlane + ':' + (Date.now() - qstart) + ':qf');
          if (!qans) continue;
          if (qans.codec !== 'flac') continue;
          NC_ADAPT.observe(qlane, Date.now() - qstart, true);
          NC_LANE_RANK.found(qlane, Date.now() - qstart);
          upgraded = qans; upgradedLane = qlane; break;
        }
        if (upgraded) {
          NC_CACHE.put(track, engine.key, upgraded);
          if (recentKey) NC_RECENT.put(recentKey, upgraded, Date.now());
          NC_LOG_ALWAYS('[NC-LANES] ' + engine.key + ' result=ok ahead=' + ahead + ' winner=' + upgradedLane + ' upgrade=quality-first order=' + order.join(',') + ' times=' + laneTimes.join(','));
          NC_DEV_WRITE('[NC-ENGINE] ' + engine.key + ' lane=' + upgradedLane + ' ahead=' + ahead + ' codec=flac ms=' + (Date.now() - start) + ' upgrade=quality-first');
          NC_DEV_WRITE('[NC-DIAG] engine=' + engine.key + ' ahead=' + ahead + ' result=ok ' + NC_DIAG.report());
          return upgraded;
        }
      }
      NC_LOG_ALWAYS('[NC-LANES] ' + engine.key + ' result=ok ahead=' + ahead + ' winner=' + lane + ' order=' + order.join(',') + ' times=' + laneTimes.join(','));
      NC_DEV_WRITE('[NC-ENGINE] ' + engine.key + ' lane=' + lane + ' ahead=' + ahead + ' codec=' + (answer.codec || '?') + ' ms=' + (Date.now() - start));
      NC_DEV_WRITE('[NC-DIAG] engine=' + engine.key + ' ahead=' + ahead + ' result=ok ' + NC_DIAG.report());
      return answer;
    }
    // Rescue pass: the main loop skipped some lossy lanes to keep time for the lanes after
    // them (usually YouTube). If those failed fast (YouTube rate cap, empty answer), the
    // time is still there: give it to the skipped lossy lanes, cheapest need first.
    if (skippedLossy.length && deadline - Date.now() >= 1600) {
      var rescueOrder = ['jiosaavn', 'netease-lossy', 'tido-lossy', 'qobuz-lossy'];
      for (var ri = 0; ri < rescueOrder.length; ri++) {
        var rl = rescueOrder[ri];
        if (skippedLossy.indexOf(rl) < 0 || !laneEnabled(rl)) continue;
        var rleft = deadline - Date.now();
        var rneed = lossyMin[rl] || 2000;
        if (rleft < rneed - 400) continue;
        var rcap = NC_ADAPT.cap(rl, NC_ENGINES.laneCap(rl, engine));
        var rtill = Math.min(deadline, Date.now() + Math.min(Math.max(rcap, rneed), rleft));
        if (rtill - Date.now() < 800) continue;
        var rstart = Date.now();
        var rmedia = runLane(rl, track, rtill, false, engine);
        if (rmedia && !laneCodecOk(rl, rmedia)) rmedia = null;
        var ranswer = toAudioAnswer(rmedia, rl);
        laneTimes.push(rl + ':' + (Date.now() - rstart));
        if (!ranswer) {
          NC_DIAG.lane(rl, false, Date.now() - rstart, '');
          NC_ADAPT.observe(rl, Date.now() - rstart, false);
          continue;
        }
        NC_ADAPT.observe(rl, Date.now() - rstart, true);
        NC_LANE_RANK.found(rl, Date.now() - start);
        NC_DIAG.lane(rl, true, Date.now() - rstart, (rmedia && rmedia.provider) || '');
        NC_CACHE.put(track, engine.key, ranswer);
        if (recentKey) NC_RECENT.put(recentKey, ranswer, Date.now());
        NC_LOG_ALWAYS('[NC-LANES] ' + engine.key + ' result=ok ahead=' + ahead + ' winner=' + rl + ' rescue=1 order=' + order.join(',') + ' times=' + laneTimes.join(','));
        NC_DEV_WRITE('[NC-ENGINE] ' + engine.key + ' lane=' + rl + ' ahead=' + ahead + ' codec=' + (ranswer.codec || '?') + ' ms=' + (Date.now() - start) + ' rescue=1');
        NC_DEV_WRITE('[NC-DIAG] engine=' + engine.key + ' ahead=' + ahead + ' result=ok ' + NC_DIAG.report());
        return ranswer;
      }
    }
    if (recentKey) NC_RECENT.put(recentKey, null, Date.now());
    NC_LOG_ALWAYS('[NC-LANES] ' + engine.key + ' result=miss ahead=' + ahead + ' order=' + order.join(',') + ' times=' + laneTimes.join(','));
    NC_DEV_WRITE('[NC-ENGINE] ' + engine.key + ' result=miss ahead=' + ahead + ' tried=' + lanesTried + ' lanes=' + order.join(',') + ' ms=' + (Date.now() - start));
    NC_DEV_WRITE('[NC-DIAG] engine=' + engine.key + ' ahead=' + ahead + ' result=miss ' + NC_DIAG.report());
    return null;
  });

  /* ── NC_HOOKS · download-source ──────────────────────────────────────────────────── */
  myspoti.provide('download-source', function (track) {
    if (!track || !track.title) return null;
    var start = Date.now();
    var deadline = NC_ENGINES.deadlineFor(track, start, 26000);
    var engine = NC_ENGINES.current();
    var quality = String(track.quality || 'cd').toLowerCase();
    var small = quality === 'small' || quality === 'high';
    var lossyFirst = small || !(engine.hqWindow > 0);
    var order = NC_LANE_RANK.order(lossyFirst
      ? ['qobuz-lossy', 'tido-lossy', 'netease-lossy', 'jiosaavn', 'youtube']
      : ['qobuz-hq', 'netease-hq', 'tido-hq', 'qobuz-lossy', 'tido-lossy', 'netease-lossy', 'jiosaavn', 'youtube']);
    var files = [], seen = {};
    for (var i = 0; i < order.length && files.length < 10; i++) {
      if (deadline - Date.now() < 1200) break;
      var lane = order[i];
      var till = Math.min(deadline, Date.now() + NC_ENGINES.laneCap(lane, engine));
      var media = runLane(lane, track, till, true, engine);
      if (media && !laneCodecOk(lane, media)) media = null;
      if (!media) { NC_LANE_RANK.failed(lane); continue; }
      NC_LANE_RANK.found(lane, Date.now() - start);
      var add = function (m) {
        var f = toDownloadFile(m, lane);
        if (!f || seen[f.url]) return;
        seen[f.url] = true;
        files.push(f);
      };
      if (lane === 'youtube') {
        // Downloads accept AAC (m4a) only; Opus is streaming-only for these sources.
        if (codecOf(media) === 'aac') add(media);
        var alts = media._nalivyAlternates;
        if (Object.prototype.toString.call(alts) === '[object Array]') {
          for (var a = 0; a < alts.length && files.length < 10; a++) {
            if (codecOf(alts[a]) === 'aac') add(alts[a]);
          }
        }
      } else {
        add(media);
      }
    }
    return files.length ? files.slice(0, 10) : null;
  });

  myspoti.provide('status', function () {
    // Start-up warm-up: the host runs status in the background when the extension
    // starts. One probe batch marks dead/slow lanes before the first song.
    try {
      var w = NC_BRIDGES.warm({
        qobuz: settingOn('enable_qobuz', true), tido: settingOn('enable_tido', true),
        netease: settingOn('enable_netease', true), neptune: settingOn('enable_neptune', true)
      });
      if (w) {
        NC_LOG_ALWAYS('[NC-WARM] ' + w.log);
        if (!w.coldStart && w.slow && w.slow.length) {
          for (var wi = 0; wi < w.slow.length; wi++) NC_LANE_RANK.failed(w.slow[wi], false, 60000);
        }
      }
    } catch (ignored) {}
    return { live: true, detail: 'Neptune, Qobuz, Tido, NetEase, JioSaavn, YTM, YTV' };
  });

  /* ── NC_EVENTS · Smart Queue snapshots and settings changes ──────────────────────── */
  // Each listener is registered on its own: a host without one event must still get the other.
  if (myspoti.on) {
    try {
      myspoti.on('queue', function (e) {
        NC_QUEUE.setNext(e && e.next);
        NC_DEV_WRITE('[NC-QUEUE] next=' + NC_QUEUE.depth());
      });
    } catch (e) {
      NC_DEV_WRITE('[NC-QUEUE] queue event unavailable: ' + String(e).slice(0, 80));
    }
    try {
      myspoti.on('setting', function (e) {
        if (!e) return;
        if (e.key === 'cacheSongs' && !settingOn('cacheSongs', true)) NC_CACHE.clear();
        if (e.key === 'smartQueue' && !settingOn('smartQueue', true)) NC_QUEUE.setNext([]);
        if (e.key === 'engine') { NC_LANE_RANK.reset(); NC_ADAPT.reset(); NC_RECENT.clear(); }
        if (e.key === 'cacheSongs' && !settingOn('cacheSongs', true)) NC_RECENT.clear();
      });
    } catch (e) {
      logLine('setting event unavailable: ' + String(e).slice(0, 80));
    }
  }
})();
