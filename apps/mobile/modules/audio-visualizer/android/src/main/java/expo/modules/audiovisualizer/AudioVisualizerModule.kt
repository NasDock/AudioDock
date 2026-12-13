package expo.modules.audiovisualizer

import android.media.audiofx.Visualizer
import android.util.Log
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlin.math.abs
import kotlin.math.min
import kotlin.math.sqrt

/**
 * 全局输出混音的 FFT 采样（Visualizer session 0，同 AudioEq 的均衡器模式）。
 * 主动轮询模式：不开 DataCaptureListener 回调线程，JS rAF 每帧调 sampleBands()，
 * 原生侧直接把 1024 点 FFT 对数分组为 N 个频段能量（0..255），减少桥接开销。
 *
 * 注意：需要 RECORD_AUDIO 运行时权限；部分 OEM 会静默返回全零，
 * JS 侧有连续全零检测，自动回退本地合成节奏。
 */
class AudioVisualizerModule : Module() {
  private var visualizer: Visualizer? = null
  private var fftBuf = ByteArray(0)
  private val TAG = "AudioVisualizer"

  override fun definition() = ModuleDefinition {
    Name("AudioVisualizer")

    Function("start") {
      try {
        if (visualizer != null) return@Function true
        val v = Visualizer(0) // session 0 = 全局输出混音（ExoPlayer 经 AudioTrack 输出可被捕获）
        v.captureSize = Visualizer.getCaptureSizeRange()[1] // 通常 1024
        // 不开 DataCaptureListener 回调线程：getFft() 是一次性轮询捕获，enabled 即可用
        v.enabled = true
        visualizer = v
        fftBuf = ByteArray(v.captureSize)
        Log.d(TAG, "Visualizer started, captureSize=${v.captureSize}")
        true
      } catch (e: Exception) {
        Log.e(TAG, "start failed: ${e.message}")
        false
      }
    }

    /**
     * 采样一帧 FFT 并对数分组为 bands 个频段能量（0..255，峰值保持）。
     * 未启动 / 采样失败返回空 List（JS 回退合成节奏）。
     */
    Function("sampleBands") { bands: Int ->
      val v = visualizer ?: return@Function emptyList<Double>()
      val n = fftBuf.size
      if (n == 0) return@Function emptyList<Double>()
      val status = try {
        v.getFft(fftBuf)
      } catch (e: Exception) {
        Visualizer.ERROR
      }
      if (status != Visualizer.SUCCESS) return@Function emptyList<Double>()

      // getFft 输出格式：fft[0]=DC 实部, fft[1]=Nyquist 实部, 之后 r/i 交错（k=1..n/2-1），
      // 有符号 byte。把每个 bin 转成幅值。
      val half = n / 2
      val mags = DoubleArray(half)
      mags[0] = abs(fftBuf[0].toInt()).toDouble()
      var k = 1
      while (k < half) {
        val r = fftBuf[2 * k].toInt()
        val i = fftBuf[2 * k + 1].toInt()
        mags[k] = sqrt((r * r + i * i).toDouble())
        k++
      }

      // 采样率：getSamplingRate 多数设备返回 Hz，个别实现返回 mHz，做个防御判断
      var sr = v.samplingRate
      if (sr > 96000) sr /= 1000
      if (sr <= 0) sr = 44100
      val nyquist = sr / 2.0

      // 对数分组：30Hz..Nyquist 等比映射到 bands 段（低频段窄、高频段宽，符合听感）
      val minBin = maxOf(1, (30.0 / nyquist * half).toInt())
      val maxBin = half - 1
      val out = ArrayList<Double>(bands)
      var b = 0
      while (b < bands) {
        val start = (minBin * Math.pow(maxBin.toDouble() / minBin, b.toDouble() / bands)).toInt()
        var end = (minBin * Math.pow(maxBin.toDouble() / minBin, (b + 1).toDouble() / bands)).toInt()
        if (end <= start) end = start + 1
        var peak = 0.0
        var j = start
        while (j < end && j < half) {
          if (mags[j] > peak) peak = mags[j]
          j++
        }
        // r/i 各 127 上限，幅值理论上限 ~180，钳到 255 以内留增益余量
        out.add(min(255.0, peak))
        b++
      }
      out
    }

    Function("stop") {
      try {
        visualizer?.enabled = false
        visualizer?.release()
      } catch (_: Exception) {
      }
      visualizer = null
      fftBuf = ByteArray(0)
      Log.d(TAG, "Visualizer released")
    }
  }
}
