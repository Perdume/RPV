// session.js 전용: 엔진의 콘솔 출력을 막아 플레이어 화면에 섞이지 않게 함 (오류는 process.stderr로 직접 출력)
globalThis.window = globalThis.window || {};
console.log = () => {};
console.warn = () => {};
console.error = () => {};
