/** 每个 demo 场景返回的句柄，dispose() 必须完全释放 WebGL 资源（画布可复用） */
export interface DemoHandle {
  dispose(): void
}
