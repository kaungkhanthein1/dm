// One picture and one recording become a video. Uses only what macOS already has.
// swift still-video.swift <picture> <recording> <out.mp4>    prints the length in seconds
import AVFoundation
import AppKit

func fail(_ why: String) -> Never {
  FileHandle.standardError.write(Data((why + "\n").utf8))
  exit(1)
}
let args = CommandLine.arguments
guard args.count == 4 else { fail("needs a picture, a recording and a place to write") }
guard let picture = NSImage(contentsOfFile: args[1])?.cgImage(forProposedRect: nil, context: nil, hints: nil) else { fail("the picture cannot be read") }
let (width, height) = (picture.width / 2 * 2, picture.height / 2 * 2)

let sound = AVURLAsset(url: URL(fileURLWithPath: args[2]))
guard let track = try? await sound.loadTracks(withMediaType: .audio).first, let length = try? await sound.load(.duration), length.seconds >= 1 else {
  fail("the recording cannot be read, or is shorter than a second")
}

do {
  let reader = try AVAssetReader(asset: sound)
  let pcm: [String: Any] = [
    AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 48000, AVNumberOfChannelsKey: 2,
    AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false, AVLinearPCMIsNonInterleaved: false,
  ]
  let samples = AVAssetReaderTrackOutput(track: track, outputSettings: pcm)
  reader.add(samples)

  let writer = try AVAssetWriter(outputURL: URL(fileURLWithPath: args[3]), fileType: .mp4)
  let video = AVAssetWriterInput(mediaType: .video, outputSettings: [AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: width, AVVideoHeightKey: height])
  let audio = AVAssetWriterInput(mediaType: .audio, outputSettings: [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 48000, AVNumberOfChannelsKey: 2, AVEncoderBitRateKey: 192000])
  let frames = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: video, sourcePixelBufferAttributes: nil)
  writer.add(video)
  writer.add(audio)

  var made: CVPixelBuffer?
  CVPixelBufferCreate(nil, width, height, kCVPixelFormatType_32BGRA, [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &made)
  guard let frame = made else { fail("no memory for the picture") }
  CVPixelBufferLockBaseAddress(frame, [])
  let canvas = CGContext(
    data: CVPixelBufferGetBaseAddress(frame), width: width, height: height, bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(frame),
    space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)
  canvas?.draw(picture, in: CGRect(x: 0, y: 0, width: width, height: height))
  CVPixelBufferUnlockBaseAddress(frame, [])

  guard reader.startReading() else { fail(reader.error?.localizedDescription ?? "the recording cannot be read") }
  guard writer.startWriting() else { fail(writer.error?.localizedDescription ?? "the video cannot be written") }
  writer.startSession(atSourceTime: .zero)

  // One picture a second is enough for a still.
  let last = Int64(length.seconds.rounded(.up))
  var second: Int64 = 0
  var (videoDone, audioDone) = (false, false)
  while !(videoDone && audioDone) {
    guard writer.status == .writing else { fail(writer.error?.localizedDescription ?? "the video cannot be written") }
    var moved = false
    if !videoDone && video.isReadyForMoreMediaData {
      if second < last {
        guard frames.append(frame, withPresentationTime: CMTime(value: second, timescale: 1)) else { fail(writer.error?.localizedDescription ?? "a picture was refused") }
        second += 1
      } else {
        video.markAsFinished()
        videoDone = true
      }
      moved = true
    }
    if !audioDone && audio.isReadyForMoreMediaData {
      if let piece = samples.copyNextSampleBuffer() {
        guard audio.append(piece) else { fail(writer.error?.localizedDescription ?? "a piece of the recording was refused") }
      } else {
        // The end of the file and a damaged file look the same here.
        guard reader.status == .completed else { fail(reader.error?.localizedDescription ?? "the recording stops in the middle") }
        audio.markAsFinished()
        audioDone = true
      }
      moved = true
    }
    if !moved { try await Task.sleep(nanoseconds: 2_000_000) }
  }
  writer.endSession(atSourceTime: length)
  await writer.finishWriting()
  guard writer.status == .completed else { fail(writer.error?.localizedDescription ?? "the video was not finished") }
  print(Int(length.seconds))
} catch {
  fail(error.localizedDescription)
}
