// Dashboard transcriber: Apple's on-device speech recognition for one comms channel.
//
// Reads 16 kHz, mono, 16-bit little-endian PCM on stdin (the dashboard pipes it from ffmpeg) and
// writes one JSON object per line on stdout:
//   {"t":"ready","engine":"analyzer"|"legacy"}
//   {"t":"partial","seg":3,"text":"..."}    live words; may still change
//   {"t":"final","seg":3,"text":"..."}      the corrected text for that segment
//   {"t":"status","msg":"..."}  {"t":"error","msg":"..."}
//
// macOS 26 or newer uses SpeechAnalyzer + SpeechTranscriber (live "volatile" results, then corrected
// final results). macOS 13–15 uses SFSpeechRecognizer on-device (partial results, then the final one).
//
// Options: --locale en-US   --words "Main Campus|Pastor Jon|..." (names to listen for)   --check   --legacy
//
// Built by the dashboard (node server.js --build-transcriber), or by hand:
//   swiftc -O native/transcriber/main.swift -o bin/transcriber \
//     -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker native/transcriber/Info.plist

import Foundation
import AVFoundation
import Speech

setvbuf(stdout, nil, _IOLBF, 0)
let outLock = NSLock()
func emit(_ obj: [String: Any]) {
    guard let d = try? JSONSerialization.data(withJSONObject: obj), let s = String(data: d, encoding: .utf8) else { return }
    outLock.lock(); print(s); fflush(stdout); outLock.unlock()
}

// ---------------------------------------------------------------- options
var localeId = "en-US"
var words: [String] = []
var checkOnly = false
var forceLegacy = false
do {
    var it = CommandLine.arguments.dropFirst().makeIterator()
    while let a = it.next() {
        switch a {
        case "--locale": localeId = it.next() ?? localeId
        case "--words": words = (it.next() ?? "").split(separator: "|").map { String($0).trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        case "--check": checkOnly = true
        case "--legacy": forceLegacy = true
        default: break
        }
    }
}
let inFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true)!

// ---------------------------------------------------------------- stdin
// Calls back with 0.1 s buffers until stdin closes
func readAudio(_ onBuffer: (AVAudioPCMBuffer) -> Void) {
    let stdin = FileHandle.standardInput
    let chunkBytes = 1600   // 800 frames (50 ms) * 2 bytes: small pieces keep the live words quick
    var pending = Data()
    while true {
        let d = stdin.readData(ofLength: chunkBytes)
        if d.isEmpty { break }
        pending.append(d)
        let frames = pending.count / 2
        if frames < 800 { continue }
        guard let buf = AVAudioPCMBuffer(pcmFormat: inFormat, frameCapacity: AVAudioFrameCount(frames)) else { continue }
        buf.frameLength = AVAudioFrameCount(frames)
        pending.withUnsafeBytes { raw in
            if let src = raw.baseAddress { memcpy(buf.int16ChannelData![0], src, frames * 2) }
        }
        pending.removeFirst(frames * 2)
        onBuffer(buf)
    }
}

func authorize() -> SFSpeechRecognizerAuthorizationStatus {
    var status = SFSpeechRecognizer.authorizationStatus()
    if status == .notDetermined {
        let sem = DispatchSemaphore(value: 0)
        SFSpeechRecognizer.requestAuthorization { s in status = s; sem.signal() }
        _ = sem.wait(timeout: .now() + 60)
    }
    return status
}
func authText(_ s: SFSpeechRecognizerAuthorizationStatus) -> String {
    switch s {
    case .authorized: return "authorized"
    case .denied: return "denied"
    case .restricted: return "restricted"
    default: return "not determined"
    }
}

// ---------------------------------------------------------------- macOS 26+: SpeechAnalyzer
#if compiler(>=6.2)
@available(macOS 26.0, *)
func analyzerAvailable() async -> Bool {
    guard SpeechTranscriber.isAvailable else { return false }
    return await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: localeId)) != nil
}

@available(macOS 26.0, *)
func runAnalyzer() async throws {
    let want = Locale(identifier: localeId)
    guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: want) else {
        throw NSError(domain: "transcriber", code: 1, userInfo: [NSLocalizedDescriptionKey: "Apple's speech engine doesn't support \(localeId) on this Mac"])
    }
    // .volatileResults: live words before the corrected text. .fastResults: send those live words as soon
    // as possible (without it they can arrive at nearly the same time as the corrected text).
    let transcriber = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [.volatileResults, .fastResults], attributeOptions: [])
    if let req = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
        emit(["t": "status", "msg": "Downloading Apple's speech model for \(localeId)…"])
        try await req.downloadAndInstall()
    }
    // High priority (a command-line helper otherwise runs as background work) and keep the model loaded
    let analyzer = SpeechAnalyzer(modules: [transcriber], options: SpeechAnalyzer.Options(priority: .userInitiated, modelRetention: .processLifetime))
    if !words.isEmpty {
        let ctx = AnalysisContext()
        ctx.contextualStrings[.general] = words
        try? await analyzer.setContext(ctx)
    }
    guard let fmt = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else {
        throw NSError(domain: "transcriber", code: 2, userInfo: [NSLocalizedDescriptionKey: "No audio format for the speech engine"])
    }
    let converter = fmt == inFormat ? nil : AVAudioConverter(from: inFormat, to: fmt)
    let (stream, input) = AsyncStream<AnalyzerInput>.makeStream()
    try? await analyzer.prepareToAnalyze(in: fmt)
    try await analyzer.start(inputSequence: stream)

    let results = Task(priority: .userInitiated) {
        var seg = 0
        for try await r in transcriber.results {
            let text = String(r.text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
            if r.isFinal {
                emit(["t": "final", "seg": seg, "text": text])
                seg += 1
            } else {
                emit(["t": "partial", "seg": seg, "text": text])
            }
        }
    }
    emit(["t": "ready", "engine": "analyzer"])

    let reader = Thread {
        readAudio { buf in
            if let conv = converter {
                let cap = AVAudioFrameCount(Double(buf.frameLength) * fmt.sampleRate / inFormat.sampleRate) + 32
                guard let out = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: cap) else { return }
                var used = false
                var err: NSError?
                conv.convert(to: out, error: &err) { _, status in
                    if used { status.pointee = .noDataNow; return nil }
                    used = true; status.pointee = .haveData; return buf
                }
                if err == nil && out.frameLength > 0 { input.yield(AnalyzerInput(buffer: out)) }
            } else {
                input.yield(AnalyzerInput(buffer: buf))
            }
        }
        input.finish()
    }
    reader.start()
    // Runs until stdin closes (the dashboard stopped this channel)
    while !reader.isFinished { try await Task.sleep(nanoseconds: 200_000_000) }
    try await analyzer.finalizeAndFinishThroughEndOfInput()
    _ = try? await results.value
}
#endif

// ---------------------------------------------------------------- macOS 13–15: SFSpeechRecognizer
// One recognition task at a time. A task is ended after a short pause in speech (or 50 s), which makes
// it send its final, corrected text; a new task starts straight away for the next words.
final class Legacy {
    let rec: SFSpeechRecognizer
    let q = DispatchQueue(label: "legacy")
    var req: SFSpeechAudioBufferRecognitionRequest?
    var seg = 0
    var lastText = ""
    var lastChange = Date()
    var started = Date()

    init?(locale: String) {
        guard let r = SFSpeechRecognizer(locale: Locale(identifier: locale)) else { return nil }
        rec = r
        rec.queue = OperationQueue()
    }
    func startTask() {
        let r = SFSpeechAudioBufferRecognitionRequest()
        r.shouldReportPartialResults = true
        if rec.supportsOnDeviceRecognition { r.requiresOnDeviceRecognition = true }
        if #available(macOS 13.0, *) { r.addsPunctuation = true }
        r.contextualStrings = words
        let mySeg = seg
        _ = rec.recognitionTask(with: r) { result, _ in
            guard let result = result else { return }
            let t = result.bestTranscription.formattedString
            if result.isFinal {
                emit(["t": "final", "seg": mySeg, "text": t])
            } else {
                emit(["t": "partial", "seg": mySeg, "text": t])
                self.q.async { if mySeg == self.seg && t != self.lastText { self.lastText = t; self.lastChange = Date() } }
            }
        }
        req = r; started = Date(); lastText = ""; lastChange = Date()
    }
    func append(_ buf: AVAudioPCMBuffer) {
        q.sync {
            req?.append(buf)
            let pause = !lastText.isEmpty && Date().timeIntervalSince(lastChange) > 1.2
            if pause || Date().timeIntervalSince(started) > 50 {
                req?.endAudio()          // that task now sends its final text
                seg += 1
                startTask()
            }
        }
    }
    func run() {
        q.sync { startTask() }
        emit(["t": "ready", "engine": "legacy", "onDevice": rec.supportsOnDeviceRecognition])
        readAudio { append($0) }
        q.sync { req?.endAudio() }
        Thread.sleep(forTimeInterval: 2)
    }
}

// ---------------------------------------------------------------- main
func legacyInfo() -> [String: Any] {
    let r = SFSpeechRecognizer(locale: Locale(identifier: localeId))
    return ["legacy": r != nil, "legacyOnDevice": r?.supportsOnDeviceRecognition ?? false]
}

var useAnalyzer = false
#if compiler(>=6.2)
if #available(macOS 26.0, *), !forceLegacy { useAnalyzer = await analyzerAvailable() }
#endif

if checkOnly {
    var info = legacyInfo()
    info["t"] = "check"
    info["analyzer"] = useAnalyzer
    info["locale"] = localeId
    info["auth"] = authText(SFSpeechRecognizer.authorizationStatus())
    info["os"] = ProcessInfo.processInfo.operatingSystemVersionString
    emit(info)
    exit(0)
}

let auth = authorize()
if auth != .authorized && !useAnalyzer {
    emit(["t": "error", "msg": "Speech recognition isn't allowed (\(authText(auth))). Allow it in System Settings → Privacy & Security → Speech Recognition."])
    exit(2)
}

#if compiler(>=6.2)
if useAnalyzer, #available(macOS 26.0, *) {
    do { try await runAnalyzer(); exit(0) }
    catch { emit(["t": "status", "msg": "SpeechAnalyzer stopped (\(error.localizedDescription)); using the older engine"]) }
}
#endif

guard let legacy = Legacy(locale: localeId) else {
    emit(["t": "error", "msg": "Apple's speech engine doesn't support \(localeId) on this Mac"])
    exit(3)
}
legacy.run()
exit(0)
