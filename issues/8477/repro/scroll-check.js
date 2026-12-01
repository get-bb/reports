const page = await browser.getPage("main");
const pause = () => page.evaluate(() => new Promise(resolve => setTimeout(resolve, 350)));
await page.evaluate(() => new Promise((resolve, reject) => {
  const deadline = Date.now() + 20000;
  const poll = () => {
    const viewport = document.querySelector("[data-page-scroll-viewport]");
    if (viewport && viewport.scrollHeight > viewport.clientHeight + 1000) return resolve();
    if (Date.now() > deadline) return reject(new Error("Long timeline did not render"));
    setTimeout(poll, 100);
  };
  poll();
}));
const read = () => page.evaluate(() => {
  const viewport = document.querySelector("[data-page-scroll-viewport]");
  if (!viewport) throw new Error("Timeline viewport missing");
  const rect = viewport.getBoundingClientRect();
  return {
    top: viewport.scrollTop,
    height: viewport.clientHeight,
    total: viewport.scrollHeight,
    left: rect.left,
    right: rect.right,
    y: rect.top + rect.height / 2,
    overflowY: getComputedStyle(viewport).overflowY,
  };
});
const samples = [];
for (const width of [640, 800, 1024, 1440, 1920, 2560, 800, 1920]) {
  await page.setViewport({ width, height: 900 });
  await pause();
  const rect = await read();
  await page.mouse.move((rect.left + rect.right) / 2, rect.y);
  await page.mouse.wheel({ deltaY: 100000 });
  await pause();
  for (const deltaY of [-400, 160]) {
    const before = await read();
    await page.mouse.wheel({ deltaY });
    await pause();
    const after = await read();
    const movement = after.top - before.top;
    samples.push({ width, location: "center", deltaY, before: before.top, after: after.top, movement, height: after.height, total: after.total });
    if (Math.sign(movement) !== Math.sign(deltaY)) throw new Error(JSON.stringify({ failure: "Native wheel did not move timeline", samples }));
  }
  if (width === 1920) {
    for (const [location, position] of [["left margin", rect.left + 40], ["right margin outside table of contents", rect.right - 400]]) {
      await page.mouse.move(position, rect.y);
      const overTimeline = await page.evaluate(({ position, y }) => {
        const viewport = document.querySelector("[data-page-scroll-viewport]");
        return viewport.contains(document.elementFromPoint(position, y));
      }, { position, y: rect.y });
      if (!overTimeline) throw new Error("Margin probe is over another control, not the timeline");
      const before = await read();
      await page.mouse.wheel({ deltaY: -160 });
      await pause();
      const after = await read();
      const movement = after.top - before.top;
      samples.push({ width, location, deltaY: -160, before: before.top, after: after.top, movement });
      if (movement >= 0) throw new Error(JSON.stringify({ failure: "Gutter wheel did not move timeline", samples }));
    }
  }
}
console.log(JSON.stringify({ userAgent: await page.evaluate(() => navigator.userAgent), samples }, null, 2));
await page.shot({ type: "jpeg", maxEdge: 1440, quality: 80 });
