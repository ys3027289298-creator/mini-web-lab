# carousel

`node --test` 跑自检。

## 挂载

```js
import { mountCarousel } from './src/carousel.mjs';

const c = mountCarousel(hostEl, {
  items,                 // 服务端返回的完整列表，每项 { src, widths? }
  width: 320,
  height: 180,
  dpr: window.devicePixelRatio,
  device: { memoryTier: navigator.deviceMemory },
});
c.destroy();             // 唯一销毁入口
```

## 不变式

- `destroy()` 之后 `c.live()` 恒为 `{ timers: 0, listeners: 0, images: 0, frames: 0 }`，且每个已创建的图片对象都已调用 `release()`。
- 自动播放与暂停恢复共用一个状态机（`syncAuto`），任何路径都先清旧定时器再建新的，最多一个 interval + 一个 timeout。
- 懒加载窗口 = 当前 + 相邻，半径由滑动速度放大（`adjacentRange`）；窗口外图片先 `release` 再销毁引用。
- 动画只写 `transform: translate3d(...)`，从不读 `offsetWidth` / `getBoundingClientRect` 等布局属性。
- 页面隐藏时停定时器、取消动画帧；可见时恢复。
- 设备内存等级 ≤ 2GiB 时 `autoPlay=false`（`degradeReason: 'low_memory'`），只留手动切换。

## 配置校验

`items` 整份校验，任一项不合法直接 `throw TypeError`，挂载前不产生任何副作用（不会先建半个定时器）。
`widths` 存在时 `src` 必须含 `{width}` 占位符，请求宽度按显示尺寸 × dpr 取最小够用档，并受 `maxImagePixels` 封顶。
