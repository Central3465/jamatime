import { writeFileSync, mkdirSync } from "node:fs";
const D = process.argv[2];
const B = "https://raw.githubusercontent.com/nbrosowsky/tonejs-instruments/master/samples";
const insts = ["flute","piano","violin","cello","saxophone","trumpet","guitar-acoustic","guitar-electric","guitar-nylon","clarinet"];
const notes = ["A2","C3","D3","E3","G3","A3","C4","D4","E4","F4","G4","A4","B4","C5","D5","E5","G5","A5","C6","Cs4","Ds4","Fs4","Gs4","As4"];
async function get(url, out){ const r = await fetch(url); if(!r.ok) return false; writeFileSync(out, Buffer.from(await r.arrayBuffer())); return true; }
for (const i of insts){ mkdirSync(`${D}/${i}`,{recursive:true}); let n=0; await Promise.all(notes.map(async x=>{ if(await get(`${B}/${i}/${x}.mp3`,`${D}/${i}/${x}.mp3`)) n++; })); console.log(i,n); }
mkdirSync(`${D}/drums`,{recursive:true});
const kits=["acoustic-kit","Kit3","Kit8","breakbeat13","Stark","LINN"]; let n=0;
for (const k of kits) for (const p of ["kick","snare","hihat","tom1","tom2","tom3"]) { if (await get(`https://raw.githubusercontent.com/Tonejs/audio/master/drum-samples/${k}/${p}.mp3`,`${D}/drums/${k}-${p}.mp3`)) n++; }
console.log("drums",n);
mkdirSync(`${D}/other`,{recursive:true});
for (const f of ["sorohanro_-_solo-trumpet-06.ogg","198-209-0000.hq.ogg","admiralbob77_-_Choice_-_Drum-bass.ogg","147793__setuniman__sweet-waltz-0i-22mi.hq.ogg","Kevin_MacLeod_-_Vibe_Ace.ogg","5703__Kevin_MacLeod__Hungarian_Dance_No_5.ogg"]) console.log(f, await get(`https://raw.githubusercontent.com/librosa/data/main/audio/${f}`,`${D}/other/${f}`));
