import {test,expect} from '@playwright/test';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';

test('record viewport frame rates for each quality',async({page},testInfo)=>{
  await page.goto('/',{waitUntil:'domcontentloaded'});
  await page.locator('aside.sidebar nav').getByRole('button',{name:'Simulator'}).click();
  await expect(page.locator('.scene-wrap canvas')).toBeVisible();
  const samples=[];
  for(const quality of ['Performance','Balanced','High']){
    await page.getByLabel('Graphics quality').selectOption(quality);
    await page.waitForTimeout(2500);
    const fps=await page.locator('.fps-indicator').innerText();
    samples.push({quality,fps});
  }
  const environment=await page.evaluate(()=>({userAgent:navigator.userAgent,
    devicePixelRatio:window.devicePixelRatio,width:window.innerWidth,height:window.innerHeight}));
  const result={environment,samples,note:'Headless Chrome with SwiftShader, idle viewport'};
  await mkdir(testInfo.outputDir,{recursive:true});
  await writeFile(path.join(testInfo.outputDir,'graphics-performance.json'),JSON.stringify(result,null,2));
  console.log('Viewport measurements',JSON.stringify(result));
});
