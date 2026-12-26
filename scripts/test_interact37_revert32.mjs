// interact.37 回退基线（.39 起裁切改绿框，见 test_interact39）；.32触摸区与电脑 .35 throw_wall 保留
import assert from 'node:assert';
import { readFileSync, existsSync } from 'node:fs';
let n=0; const ok=(name,c)=>{assert(c,name);n++;};
const main=readFileSync(new URL('../src/js/pet/main.js',import.meta.url),'utf8');
ok('裁切走 android_crop 纯函数', (main.includes('visibleBoxRect') || main.includes('androidCropRect')) && existsSync(new URL('../src/js/shared/android_crop.js',import.meta.url)));
const svc=readFileSync(new URL('../android/app/src/main/java/com/dazhuang/pet/PetOverlayService.kt',import.meta.url),'utf8');
ok('.32 触摸区保留', svc.includes('exemptHiddenApi') && svc.includes('installTouchRegionListener'));
const phys=readFileSync(new URL('../src/js/pet/physics.js',import.meta.url),'utf8');
ok('.35 throw_wall 保留', phys.includes('throw_wall') || phys.includes('visibleThrowEdges'));
console.log(`test_interact37_revert32: ${n} passed`);
