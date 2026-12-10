// 番号は環境の値で変えられる (同じ PC で別の作業の試験と重ならないように)
export const API_PORT = Number(process.env.E2E_API_PORT ?? 43101);
export const WEB_PORT = Number(process.env.E2E_WEB_PORT ?? 43100);
