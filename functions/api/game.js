// Cloudflare Pages Functions: 기존 게임 서버를 /api/game API에 연결합니다.
import worker from '../../worker.js';

export function onRequest({ request, env }) {
  return worker.fetch(request, env);
}
