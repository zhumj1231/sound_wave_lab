# 声波实验室 · 波形、傅里叶展开与钢琴模拟调子 (Sound Wave Lab)

一个零第三方依赖的纯前端交互式声学实验室网站（HTML5 Canvas + Web Audio API），用于直观演示：

1. **看清声音的波形**：从真实人声清唱、本地上传音频或麦克风实时录音中截取 16–60ms 时间切片，观察局部空气振动的周期性与主基频 $f_0$。
2. **傅里叶展开与正弦波还原**：实时计算离散傅里叶变换（DFT / FFT），通过滑块或动画将复杂波形逐阶展开为纯正弦波之和，支持旋转矢量圆（Epicycles）几何视图及原声/叠加声对比试听。
3. **为什么钢琴可以模拟它的调子**：通过连续音高轨迹 $f_0(t)$ 与十二平均律钢琴卷帘图对比、原声与同音高钢琴键时域波形/频域泛音对齐对照，以及交互式虚拟钢琴键盘，直观解释“同调不同音”与“缺失基频补全”原理。

## 本地运行

需要 Node.js（仅用于启动本地静态服务器，无任何 `npm` 依赖）：

```bash
node server.js
```

然后浏览器打开 `http://127.0.0.1:4173/`。

## 音频素材说明

- `assets/twinkle-vocal.ogg`：来自 Wikimedia Commons 的 CC0（Public Domain）无伴奏清唱录音 *Twinkle Twinkle Little Star - sung with full lyrics*（Author: Dcoetzee）。
