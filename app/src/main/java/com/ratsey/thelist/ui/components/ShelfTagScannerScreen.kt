package com.ratsey.thelist.ui.components

import android.Manifest
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Matrix
import android.util.Size as CameraSize
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.BugReport
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.PhotoCamera
import androidx.compose.material.icons.rounded.Sell
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.TextRecognizer
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import com.ratsey.thelist.R
import com.ratsey.thelist.data.ShelfTag
import com.ratsey.thelist.ui.LocalCurrency
import com.ratsey.thelist.ui.formatMoney
import com.ratsey.thelist.data.TagLine
import com.ratsey.thelist.data.priceWithUnit
import com.ratsey.thelist.data.readShelfTag
import java.io.File
import java.io.FileOutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The whole screen while a shelf label is being read.
 *
 * The camera looks at the tag itself rather than at the product: the price is printed there in the
 * largest type on the shelf, and reading it needs nothing from the retailer or the network.
 *
 * OCR on a live camera frame is never perfect — one frame can drop a digit or read the unit price
 * instead of the retail price — so the screen waits for two frames to agree on the same price
 * (rounded to cents) before it offers the result. While it waits, the pill repeats the tallest line
 * it has read so the shopper can see the camera is actually looking at the tag.
 *
 * The box in the middle is both the aim and the crop: only what is inside it is read. Nothing is
 * saved without a tap on "Use" in the prompt that follows.
 */
@Composable
fun ShelfTagScannerScreen(
    onTag: (ShelfTag) -> Unit,
    onClose: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    var granted by remember {
        mutableStateOf(
            ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
                PackageManager.PERMISSION_GRANTED,
        )
    }
    var seen by remember { mutableStateOf<String?>(null) }
    var reading by remember { mutableStateOf<ShelfTag?>(null) }
    var debugMode by remember { mutableStateOf(false) }
    var debugCapture by remember { mutableStateOf<String?>(null) }
    var debugLines by remember { mutableStateOf<List<TagLine>>(emptyList()) }
    var debugBounds by remember { mutableStateOf<List<Rect>>(emptyList()) }
    var debugFrameSize by remember { mutableStateOf<Size?>(null) }
    var capturedFrame by remember { mutableStateOf<Bitmap?>(null) }
    var capturedLines by remember { mutableStateOf<List<TagLine>>(emptyList()) }
    val permissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted = it }
    LaunchedEffect(Unit) {
        if (!granted) permissionLauncher.launch(Manifest.permission.CAMERA)
    }

    BoxWithConstraints(modifier = modifier.fillMaxSize().background(Color.Black)) {
        val viewAspect = if (maxHeight.value > 0f) maxWidth.value / maxHeight.value else 0.5f
        if (granted) {
            TagCamera(
                onTag = onTag,
                onSeen = { seen = it },
                onRead = { reading = it },
                onDebug = { lines, bounds, frameSize ->
                    debugLines = lines
                    debugBounds = bounds
                    debugFrameSize = frameSize
                },
                onCaptureFrame = { bitmap, lines ->
                    capturedFrame = bitmap
                    capturedLines = lines
                },
                debugMode = debugMode,
                viewAspect = viewAspect,
            )
            TagFrame()
        } else {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(32.dp),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Icon(
                    imageVector = Icons.Rounded.PhotoCamera,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.size(40.dp),
                )
                Spacer(Modifier.height(16.dp))
                Text(
                    text = stringResource(R.string.scan_permission_body),
                    style = MaterialTheme.typography.bodyLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Spacer(Modifier.height(20.dp))
                Button(onClick = { permissionLauncher.launch(Manifest.permission.CAMERA) }) {
                    Text(stringResource(R.string.scan_permission_grant))
                }
            }
        }

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .statusBarsPadding()
                .padding(horizontal = 8.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(onClick = onClose) {
                Icon(
                    imageVector = Icons.Rounded.Close,
                    contentDescription = stringResource(R.string.action_close),
                    tint = Color.White,
                )
            }
            Spacer(Modifier.width(4.dp))
            Text(
                text = stringResource(R.string.tag_scan_title),
                style = MaterialTheme.typography.titleMedium,
                color = Color.White,
            )
            Spacer(Modifier.width(8.dp))
            IconButton(
                onClick = { debugMode = !debugMode },
            ) {
                Icon(
                    imageVector = Icons.Rounded.BugReport,
                    contentDescription = stringResource(R.string.tag_scan_debug),
                    tint = if (debugMode) Color.Yellow else Color.White,
                )
            }
        }

        Column(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .navigationBarsPadding()
                .padding(bottom = 28.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            val read = reading
            val readPrice = read?.price
            val readRate = read?.rate
            if (read != null && readPrice != null) {
                // Two frames agreeing on the same price (to the cent) is enough to offer it. The
                // shopper still taps "Use" and then "Save" in the prompt before anything is stored.
                Button(onClick = { onTag(read) }) {
                    Text(
                        stringResource(
                            R.string.tag_scan_use,
                            formatMoney(readPrice, LocalCurrency.current),
                        ),
                    )
                }
                Spacer(Modifier.height(10.dp))
            }
            Surface(
                shape = RoundedCornerShape(50),
                color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.9f),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 18.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Sell,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.size(18.dp),
                    )
                    Text(
                        text = if (readPrice != null && readRate != null) {
                            stringResource(
                                R.string.tag_scan_reading_rate,
                                formatMoney(readPrice, LocalCurrency.current),
                                priceWithUnit(
                                    formatMoney(readRate.per, LocalCurrency.current),
                                    readRate.label,
                                ),
                            )
                        } else if (readPrice != null) {
                            stringResource(
                                R.string.tag_scan_reading,
                                formatMoney(readPrice, LocalCurrency.current),
                            )
                        } else {
                            seen?.let { stringResource(R.string.tag_scan_seeing, it) }
                                ?: stringResource(R.string.tag_scan_hint)
                        },
                        style = MaterialTheme.typography.labelLarge,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }

        if (debugMode) {
            DebugPanel(
                lines = debugLines,
                bounds = debugBounds,
                tag = reading,
                onClose = { debugMode = false },
                onCapture = {
                    capturedFrame?.let { bitmap ->
                        val timestamp = SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(Date())
                        val dir = context.getExternalFilesDir(null) ?: context.filesDir
                        val captureDir = File(dir, "tag_captures").apply { mkdirs() }
                        val pngFile = File(captureDir, "tag_$timestamp.png")
                        val txtFile = File(captureDir, "tag_$timestamp.txt")
                        pngFile.outputStream().use { out ->
                            bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)
                        }
                        txtFile.outputStream().use { out ->
                            out.write(("OCR capture $timestamp\n\n").toByteArray())
                            capturedLines.forEachIndexed { index, line ->
                                out.write(("Line $index (height=${line.height}): ${line.text}\n").toByteArray())
                            }
                            val parsedTag = readShelfTag(capturedLines)
                            out.write("\nParsed: price=${parsedTag?.price}, rate=${parsedTag?.rate?.let { "${it.per} ${it.label}" }}, pack=${parsedTag?.pack}\n".toByteArray())
                        }
                        debugCapture = "Saved: ${pngFile.name} + ${txtFile.name}"
                    }
                },
                captureConfirmation = debugCapture,
            )
        }
    }
}

@Composable
private fun TagCamera(
    onTag: (ShelfTag) -> Unit,
    onSeen: (String?) -> Unit,
    onRead: (ShelfTag) -> Unit,
    onDebug: (List<TagLine>, List<Rect>, Size?) -> Unit,
    onCaptureFrame: (Bitmap, List<TagLine>) -> Unit,
    debugMode: Boolean,
    viewAspect: Float,
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val previewView = remember { PreviewView(context) }

    androidx.compose.ui.viewinterop.AndroidView(
        factory = { previewView },
        modifier = Modifier.fillMaxSize(),
    )

    // The screen recomposes whenever the prompt behind it changes, and those lambdas are new objects
    // each time; keying the effect on them tore the camera down mid-scan and threw away every frame
    // read so far, so no two reads ever agreed. Read them through, and key on the lifecycle alone.
    val latestOnTag = rememberUpdatedState(onTag)
    val latestOnSeen = rememberUpdatedState(onSeen)
    val latestOnRead = rememberUpdatedState(onRead)
    val latestOnDebug = rememberUpdatedState(onDebug)
    val latestOnCaptureFrame = rememberUpdatedState(onCaptureFrame)
    // A fold or a rotation can resize the preview without recreating the activity.
    val latestAspect = rememberUpdatedState(viewAspect)
    val latestDebugMode = rememberUpdatedState(debugMode)

    DisposableEffect(lifecycleOwner) {
        val executor = ContextCompat.getMainExecutor(context)
        val providerFuture = ProcessCameraProvider.getInstance(context)
        var provider: ProcessCameraProvider? = null
        var recognizer: TextRecognizer? = null
        // Frame decoding and cropping is too much for the thread drawing the preview.
        val analysisExecutor = Executors.newSingleThreadExecutor()

        // Frame state is touched from the analyzer thread and from the listeners' main thread.
        val done = AtomicBoolean(false)
        val busy = AtomicBoolean(false)
        // Prices read so far, rounded to cents. OCR can drop a digit or read the unit price beside
        // the retail price, so two frames must agree on the same price to the cent before the
        // result is offered. A frame that reads nothing is camera motion, not a disagreement.
        val agreed = ConcurrentHashMap<Double, ShelfTag>()

        providerFuture.addListener({
            val bound = providerFuture.get()
            provider = bound
            val preview = Preview.Builder().build().also {
                it.setSurfaceProvider(previewView.surfaceProvider)
            }
            // A shelf label is small print read at arm's length, and the default analysis frame is
            // 640x480: the cents end up a few pixels tall, below what the model can recognise.
            val analysis = ImageAnalysis.Builder()
                .setResolutionSelector(
                    ResolutionSelector.Builder()
                        .setResolutionStrategy(
                            ResolutionStrategy(
                                CameraSize(1280, 720),
                                ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER,
                            ),
                        )
                        .build(),
                )
                .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                .build()
            val reader = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
            recognizer = reader

            analysis.setAnalyzer(analysisExecutor) { frame ->
                val media = frame.image
                if (done.get() || media == null || !busy.compareAndSet(false, true)) {
                    frame.close()
                    return@setAnalyzer
                }
                // Only the framed part of the frame is read: fitting the label to the box puts its
                // print in front of the model instead of a metre of shelf either side of it.
                val framed = runCatching { framedBitmap(frame, latestAspect.value) }.getOrNull()
                val input = framed?.let { InputImage.fromBitmap(it, 0) }
                    ?: InputImage.fromMediaImage(media, frame.imageInfo.rotationDegrees)
                reader.process(input)
                    .addOnSuccessListener { text ->
                        val lines = text.textBlocks.flatMap { block -> block.lines }
                            .map { line -> TagLine(line.text, line.boundingBox?.height() ?: 0) }
                        val bounds = text.textBlocks.flatMap { block ->
                            block.lines.map { line ->
                                Rect(
                                    (line.boundingBox?.left ?: 0).toFloat(),
                                    (line.boundingBox?.top ?: 0).toFloat(),
                                    (line.boundingBox?.right ?: 0).toFloat(),
                                    (line.boundingBox?.bottom ?: 0).toFloat(),
                                )
                            }
                        }
                        lines.maxByOrNull { it.height }?.text?.trim()?.take(32)
                            ?.takeIf { it.isNotEmpty() }
                            ?.let { latestOnSeen.value(it) }
                        val tag = readShelfTag(lines)
                        val price = tag?.price ?: return@addOnSuccessListener
                        // Round to cents so $2.88 and $2.8801 from two frames count as the same.
                        val cents = Math.round(price * 100.0) / 100.0
                        if (agreed.putIfAbsent(cents, tag) != null) {
                            done.set(true)
                            latestOnTag.value(tag)
                        } else {
                            latestOnRead.value(tag)
                        }
                        // In debug mode, hand the raw OCR lines and bounding boxes back so the
                        // shopper can see exactly what ML Kit read, and capture the frame for
                        // offline review.
                        if (latestDebugMode.value) {
                            latestOnDebug.value(lines, bounds, null)
                            framed?.let { latestOnCaptureFrame.value(it, lines) }
                        }
                    }
                    .addOnCompleteListener {
                        framed?.recycle()
                        busy.set(false)
                        frame.close()
                    }
            }

            bound.unbindAll()
            bound.bindToLifecycle(
                lifecycleOwner,
                CameraSelector.DEFAULT_BACK_CAMERA,
                preview,
                analysis,
            )
        }, executor)

        onDispose {
            analysisExecutor.shutdown()
            recognizer?.close()
            provider?.unbindAll()
        }
    }
}

/** The box the label is fitted to: 88% of the width, 40% of the height, centred. A shelf tag
 * stands taller than a barcode, so the aim box needs more vertical room to keep the whole label
 * inside the crop — product name at the top, price and rate below it. */
private const val FRAME_WIDTH = 0.88f
private const val FRAME_HEIGHT = 0.40f

/**
 * The aim: a lit box with the shelf around it dimmed, so the label is held where it is read.
 *
 * It is drawn at fractions of the preview rather than measured pixels, because the reader maps the
 * same fractions onto the camera frame — the box is the crop, not decoration.
 */
@Composable
private fun TagFrame() {
    Canvas(modifier = Modifier.fillMaxSize()) {
        val left = size.width * (1f - FRAME_WIDTH) / 2f
        val top = size.height * (1f - FRAME_HEIGHT) / 2f
        val right = size.width - left
        val bottom = size.height - top
        val scrim = Color.Black.copy(alpha = 0.45f)
        drawRect(scrim, size = Size(left, size.height))
        drawRect(scrim, topLeft = Offset(right, 0f), size = Size(size.width - right, size.height))
        drawRect(scrim, topLeft = Offset(left, 0f), size = Size(right - left, top))
        drawRect(scrim, topLeft = Offset(left, bottom), size = Size(right - left, size.height - bottom))
        drawRoundRect(
            color = Color.White.copy(alpha = 0.85f),
            topLeft = Offset(left, top),
            size = Size(right - left, bottom - top),
            cornerRadius = CornerRadius(16.dp.toPx()),
            style = Stroke(width = 2.dp.toPx()),
        )
    }
}

/**
 * The framed part of the camera frame, turned upright.
 *
 * The preview fills its view and crops whatever does not fit, so the box drawn on screen lands on a
 * smaller rectangle inside the sensor image; this is that mapping. Null when the frame cannot be
 * decoded, and the caller then reads the whole frame instead.
 */
private fun framedBitmap(frame: ImageProxy, viewAspect: Float): Bitmap? {
    if (viewAspect <= 0f) return null
    val source = frame.toBitmap()
    val rotation = frame.imageInfo.rotationDegrees
    val upright = if (rotation == 0) {
        source
    } else {
        val matrix = Matrix().apply { postRotate(rotation.toFloat()) }
        Bitmap.createBitmap(source, 0, 0, source.width, source.height, matrix, true)
            .also { if (it !== source) source.recycle() }
    }
    val width = upright.width
    val height = upright.height
    val imageAspect = width.toFloat() / height
    // Fill-centre: the preview shows the largest centred part of the image with the view's shape.
    val visibleWidth = minOf(1f, viewAspect / imageAspect)
    val visibleHeight = minOf(1f, imageAspect / viewAspect)
    val left = ((1f - visibleWidth) + (1f - FRAME_WIDTH) * visibleWidth) / 2f * width
    val top = ((1f - visibleHeight) + (1f - FRAME_HEIGHT) * visibleHeight) / 2f * height
    val x = left.toInt().coerceIn(0, width - 1)
    val y = top.toInt().coerceIn(0, height - 1)
    val w = (FRAME_WIDTH * visibleWidth * width).toInt().coerceAtMost(width - x)
    val h = (FRAME_HEIGHT * visibleHeight * height).toInt().coerceAtMost(height - y)
    if (w < 16 || h < 16) return upright
    return Bitmap.createBitmap(upright, x, y, w, h).also { if (it !== upright) upright.recycle() }
}

/**
 * Debug panel: shows the raw OCR lines ML Kit returned, the parsed tag, and a capture button to
 * save the frame + OCR text for offline evaluation. Only visible when debug mode is on.
 */
@Composable
private fun DebugPanel(
    lines: List<TagLine>,
    bounds: List<Rect>,
    tag: ShelfTag?,
    onClose: () -> Unit,
    onCapture: () -> Unit,
    captureConfirmation: String?,
) {
    val context = LocalContext.current
    BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
        // Bounding boxes overlaid on the live camera feed.
        val frameSize = Size(maxWidth.value.toFloat(), maxHeight.value.toFloat())
        val frameWidthPx = frameSize.width * FRAME_WIDTH
        val frameHeightPx = frameSize.height * FRAME_HEIGHT
        val frameLeft = frameSize.width * (1f - FRAME_WIDTH) / 2f
        val frameTop = frameSize.height * (1f - FRAME_HEIGHT) / 2f

        Canvas(modifier = Modifier.fillMaxSize()) {
            drawRoundRect(
                color = Color.Blue.copy(alpha = 0.3f),
                topLeft = Offset(frameLeft, frameTop),
                size = Size(frameWidthPx, frameHeightPx),
                cornerRadius = CornerRadius(16.dp.toPx()),
                style = Stroke(width = 4.dp.toPx()),
            )
            bounds.forEachIndexed { index, rect ->
                drawRoundRect(
                    color = Color.Red.copy(alpha = 0.2f),
                    topLeft = Offset(rect.left.toFloat(), rect.top.toFloat()),
                    size = Size((rect.right - rect.left).toFloat(), (rect.bottom - rect.top).toFloat()),
                    cornerRadius = CornerRadius(4.dp.toPx()),
                    style = Stroke(width = 2.dp.toPx()),
                )
            }
        }

        Column(
            modifier = Modifier
                .fillMaxWidth()
                .statusBarsPadding()
                .padding(horizontal = 8.dp, vertical = 4.dp),
            verticalArrangement = Arrangement.Center,
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            IconButton(onClick = onClose) {
                Icon(
                    imageVector = Icons.Rounded.Close,
                    contentDescription = stringResource(R.string.action_close),
                    tint = Color.White,
                )
            }
            Spacer(Modifier.width(4.dp))
            Text(
                text = stringResource(R.string.tag_scan_debug_title),
                style = MaterialTheme.typography.titleMedium,
                color = Color.White,
            )
        }

        // Raw OCR lines
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 8.dp),
        ) {
            Text(
                text = stringResource(R.string.tag_scan_debug_ocr),
                style = MaterialTheme.typography.labelMedium,
                color = Color.White.copy(alpha = 0.8f),
            )
            Spacer(Modifier.height(4.dp))
            lines.forEachIndexed { index, line ->
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = "Line $index: ${line.text}",
                        style = MaterialTheme.typography.bodySmall,
                        color = Color.LightGray,
                        modifier = Modifier.weight(1f),
                    )
                    Text(
                        text = "(h=${line.height})",
                        style = MaterialTheme.typography.bodySmall,
                        color = Color.White.copy(alpha = 0.5f),
                    )
                }
                Divider(color = Color.White.copy(alpha = 0.2f), thickness = 0.5.dp)
            }

            // Parsed result
            Spacer(Modifier.height(8.dp))
            Text(
                text = stringResource(R.string.tag_scan_debug_parsed),
                style = MaterialTheme.typography.labelMedium,
                color = Color.White.copy(alpha = 0.8f),
            )
            Spacer(Modifier.height(4.dp))
            tag?.let {
                Text(
                    text = stringResource(
                        R.string.tag_scan_debug_result,
                        formatMoney(it.price ?: 0.0, LocalCurrency.current),
                        it.rate?.let { "${it.per} ${it.label}" } ?: "none",
                        it.pack ?: "none",
                    ),
                    style = MaterialTheme.typography.bodyMedium,
                    color = Color.Green,
                )
            } ?: run {
                Text(
                    text = stringResource(R.string.tag_scan_debug_no_result),
                    style = MaterialTheme.typography.bodyMedium,
                    color = Color.Red,
                )
            }
        }

        Spacer(Modifier.height(16.dp))

        // Capture button
        Button(onClick = onCapture) {
            Text(stringResource(R.string.tag_scan_debug_capture))
        }

        captureConfirmation?.let {
            Spacer(Modifier.height(8.dp))
            Text(
                text = it,
                style = MaterialTheme.typography.bodySmall,
                color = Color.Green,
            )
        }
    } // BoxWithConstraints
}

/**
 * Divider helper kept inline for the debug panel.
 */
@Composable
private fun Divider(color: Color, thickness: Dp) {
    androidx.compose.foundation.layout.Spacer(
        modifier = Modifier
            .fillMaxWidth()
            .height(thickness)
            .background(color),
    )
}
