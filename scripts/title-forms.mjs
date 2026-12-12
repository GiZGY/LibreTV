// Compile one-character search keys, not a general text translation engine.
// Keep the dictionaries off the homepage and out of the application bundle.
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
const require=createRequire(import.meta.url);
export async function titleForms(){
 const cc=require('opencc-js').Converter({from:'tw',to:'cn'}),pinyin=require('tiny-pinyin');
 const licenses=await Promise.all(['opencc-js','tiny-pinyin'].map(name=>readFile(new URL('../node_modules/'+name+'/LICENSE',import.meta.url),'utf8')));
 let from='',to='',letters='';
 for(let i=0x4e00;i<=0x9fff;i++){
  const char=String.fromCharCode(i),fold=cc(char),simple=fold.length===1?fold:char;
  if(simple!==char){from+=char;to+=simple;}
  letters+=pinyin.convertToPinyin(simple).match(/^[A-Z]/)?.[0].toLowerCase()||'-';
 }
 return '/*! '+licenses.join('\n')+' */\nwindow.OpenStreamTitleForms='+JSON.stringify({from,to,letters})+';\n';
}
