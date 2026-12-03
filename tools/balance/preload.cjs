// 렌더러 전용 모듈(DataManager)이 Node에서 window를 찾을 수 있도록
globalThis.window = globalThis.window || {};
