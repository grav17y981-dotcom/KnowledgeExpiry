function healthResponse(): Response {
  return new Response('{"status":"ok"}', {
    status: 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

export default function health(request: Request): Response {
  return request.method === "GET" || request.method === "HEAD"
    ? healthResponse()
    : new Response("", { status: 405, headers: { allow: "GET, HEAD" } });
}

export const config = { path: "/health" };
