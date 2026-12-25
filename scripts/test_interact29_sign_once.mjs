// interact.29：常驻标牌只保留提醒页底部一组
import assert from 'node:assert'; import fs from 'node:fs'; import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root=path.join(path.dirname(fileURLToPath(import.meta.url)),'..'); let n=0;
const ok=(c,m)=>{assert.ok(c,m);n++;};
const s=fs.readFileSync(path.join(root,'src/js/panel/page_remind.js'),'utf8');
const cnt=(re)=>(s.match(re)||[]).length;
ok(cnt(/常驻标牌<\/div>/g)===1,'标牌块恒为1');
ok(cnt(/id="sign-phrases-text"/g)===1,'文本框恒为1');
ok(cnt(/id="sign-phrases-save"/g)===1,'保存按钮恒为1');
ok(cnt(/id="sign-phrases-reset"/g)===1,'恢复按钮恒为1');
ok(s.indexOf('提醒列表')<s.indexOf('常驻标牌</div>'),'在提醒列表之后');
ok(s.indexOf('常驻标牌</div>')>s.indexOf('rem-list'),'不在新建提醒区');
ok(cnt(/sign-phrases-save'\)/g)===1,'保存绑定只一份');
ok(s.includes("PS.cfg.pet.sign_phrases = lines.length"),'保存照常');
ok(s.includes("PS.cfg.pet.sign_phrases = SIGN_PHRASES.slice()"),'恢复默认照常');
console.log(`test_interact29_sign_once: ${n} assertions passed`);
