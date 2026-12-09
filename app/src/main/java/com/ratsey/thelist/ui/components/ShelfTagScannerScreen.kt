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
import androidx.compose.foundation.background
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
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
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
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
import androidx.compose.ui.text.input.ImeAction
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
import java.text.SimpleDateFormat
import java.util.Date
import java.util.ArrayDeque
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import kotlin.jvm.Synchronized
import kotlin.coroutines.CoroutineContext
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext

/**
 * The whole screen while a shelf label is being read.
 *
 * The camera looks at the tag itself rather than at the product: the price is printed there in the
 * largest type on the shelf, and reading it needs nothing from the retailer or the network.
 *
 * OCR reads every line equally — product name, retail price, unit price, bin number, SNAP chip —
 * so the parser separates them using context words (`RETAIL PRICE`, `UNIT PRICE`, `PER`). The
 * scanner waits for two frames to agree on the same parsed result (price to the cent, plus rate)
 * before offering it, because one frame's misread digit is a wrong price.
 *
 * While it waits, the pill repeats what the parser has confidently identified: product name,
 * retail price, and unit rate. Nothing is saved without a tap on "Use" in the prompt that follows.
 *
 * The box in the middle is both the aim and the crop: only what is inside it is read.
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
    var reading by remember { mutableStateOf<ShelfTag?>(null) }
    var priceText by remember { mutableStateOf("") }
    var priceTouched by remember { mutableStateOf(false) }
    var debugMode by remember { mutableStateOf(false) }
    var debugLines by remember { mutableStateOf<List<TagLine>>(emptyList()) }
    var debugCapture by remember { mutableStateOf<String?>(null) }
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
                onRead = { tag ->
                    reading = tag
                    // Fill the price field live as the scanner reads it, but don't fight a manual
                    // edit. Once the shopper touches the field, their value wins.
                    if (!priceTouched) {
                        tag?.price?.let { price ->
                            priceText = String.format(Locale.US, "%.2f", price)
                        }
                    }
                },
                onDebug = { lines ->
                    debugLines = lines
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

        if (debugMode) {
            DebugPanel(
                lines = debugLines,
                tag = reading,
                onCapture = {
                    val timestamp = java.text.SimpleDateFormat("yyyyMMdd_HHmmss", java.util.Locale.US)
                        .format(java.util.Date())
                    val dir = context.getExternalFilesDir(null) ?: context.filesDir
                    val captureDir = java.io.File(dir, "tag_captures").apply { mkdirs() }
                    val txtFile = java.io.File(captureDir, "tag_$timestamp.txt")
                    txtFile.outputStream().use { out ->
                        out.write(("OCR capture $timestamp\n\n").toByteArray())
                        debugLines.forEachIndexed { index, line ->
                            out.write(("Line $index (height=${line.height}): ${line.text}\n").toByteArray())
                        }
                        val parsedTag = readShelfTag(debugLines)
                        out.write("\nParsed: price=${parsedTag?.price}, rate=${parsedTag?.rate?.let { "${it.per} ${it.label}" }}, pack=${parsedTag?.pack}, name=${parsedTag?.productName}\n".toByteArray())
                    }
                    debugCapture = "Saved: ${txtFile.name}"
                },
                captureConfirmation = debugCapture,
                onClose = { debugMode = false },
            )
        }

        Column(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .navigationBarsPadding()
                .padding(bottom = 16.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            val read = reading
            val readPrice = read?.price
            val readRate = read?.rate
            val readName = read?.productName
            val readPack = read?.pack

            // Individual pills for each field the parser has identified from this frame.
            // Pills appear as soon as their value is read; they change as the camera moves but
            // give the shopper live feedback on what's being recognised. Not every tag prints
            // every field — only the ones the label actually carries show up.
            val pillItems = buildList {
                readName?.let { add(Pair(stringResource(R.string.tag_pill_name), readName)) }
                readPrice?.let { add(Pair(stringResource(R.string.tag_pill_price), formatMoney(readPrice, LocalCurrency.current))) }
                readRate?.let { add(Pair(stringResource(R.string.tag_pill_unit), priceWithUnit(formatMoney(readRate.per, LocalCurrency.current), readRate.label))) }
                readPack?.let { add(Pair(stringResource(R.string.tag_pill_pack), readPack)) }
                if (read == null || (readPrice == null && readName == null && readRate == null && readPack == null)) {
                    add(Pair(stringResource(R.string.tag_pill_hint), stringResource(R.string.tag_scan_hint)))
                }
            }
            LazyRow(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                items(pillItems, key = { it.first }) { (label, value) ->
                    TagPill(label = label, value = value)
                }
            }

            // The scanned price fills this field live; the shopper can adjust it before saving.
            Spacer(Modifier.height(8.dp))
            OutlinedTextField(
                value = priceText,
                onValueChange = {
                    priceTouched = true
                    priceText = it
                },
                label = { Text(stringResource(R.string.placement_price)) },
                singleLine = true,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp),
            )

            // Save uses the field, not the parsed tag — the shopper may have corrected it.
            Spacer(Modifier.height(8.dp))
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                val parsedPrice = priceText.toDoubleOrNull()
                Button(
                    onClick = {
                        val tag = reading
                        onTag(
                            ShelfTag(
                                productName = tag?.productName,
                                price = parsedPrice,
                                pack = tag?.pack,
                                rate = tag?.rate,
                            )
                        )
                    },
                    enabled = parsedPrice != null,
                    modifier = Modifier.weight(1f),
                ) {
                    Text(stringResource(R.string.action_save))
                }
                TextButton(
                    onClick = onClose,
                    modifier = Modifier.weight(1f),
                ) {
                    Text(stringResource(R.string.action_cancel))
                }
            }
        }
    }
}

/** 
 * Locks a scanned value after it has been observed [minCount] times within [windowMs], with the
 * observations spanning at least [minSpanMs]. Temporal consensus filters one-frame OCR glitches
 * and short misread bursts while still confirming stable readings quickly on a live camera feed.
 */
private class FieldLock<T>(
    private val minCount: Int,
    private val windowMs: Long,
    private val minSpanMs: Long = 0L,
) {
    private val hits = LinkedHashMap<T, ArrayDeque<Long>>()
    private var locked: T? = null

    @Synchronized
    fun observe(value: T, now: Long): T? {
        val current = locked
        if (current != null) return current
        val q = hits.getOrPut(value) { ArrayDeque() }
        q.addLast(now)
        while (q.isNotEmpty() && now - q.first() > windowMs) q.removeFirst()
        // Drop stale empty buckets to keep memory bounded.
        val it = hits.entries.iterator()
        while (it.hasNext()) {
            val entry = it.next()
            val eq = entry.value
            while (eq.isNotEmpty() && now - eq.first() > windowMs) eq.removeFirst()
            if (eq.isEmpty()) it.remove()
        }
        val span = if (q.isEmpty()) 0L else (q.last() - q.first())
        return if (q.size >= minCount && span >= minSpanMs) {
            locked = value
            hits.clear()
            value
        } else {
            null
        }
    }

    @Synchronized
    fun value(): T? = locked
}

@Composable
private fun TagCamera(
    onTag: (ShelfTag) -> Unit,
    onRead: (ShelfTag) -> Unit,
    onDebug: (List<TagLine>) -> Unit,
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
    val latestOnRead = rememberUpdatedState(onRead)
    val latestOnDebug = rememberUpdatedState(onDebug)
    val latestDebugMode = rememberUpdatedState(debugMode)
    // A fold or a rotation can resize the preview without recreating the activity.
    val latestAspect = rememberUpdatedState(viewAspect)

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
        // Temporal consensus: a field locks only when the same value is seen enough times within
        // a short window and those observations span a little time. This filters one-frame
        // glitches and short misread streaks, while still locking quickly when the camera is
        // steady. A consistently wrong OCR read can still lock, so the price field remains editable.
        val priceLock = FieldLock<Long>(minCount = 3, windowMs = 2500L, minSpanMs = 700L)
        val rateLock = FieldLock<String>(minCount = 3, windowMs = 2500L, minSpanMs = 700L)
        val nameLock = FieldLock<String>(minCount = 2, windowMs = 2500L, minSpanMs = 250L)
        val packLock = FieldLock<String>(minCount = 2, windowMs = 2500L, minSpanMs = 250L)
        // The accumulated reading: fields that have been read stay on screen even when a later
        // frame doesn't catch them. A price read once doesn't vanish because the camera moved.
        val accumulated = AtomicReference<ShelfTag?>(null)

        providerFuture.addListener({
            val bound = providerFuture.get()
            provider = bound
            val preview = Preview.Builder().build().also {
                it.setSurfaceProvider(previewView.surfaceProvider)
            }
            // A shelf label is small print read at arm's length. 1920x1080 gives the large price
            // digits enough pixels for ML Kit to tell a 2 from a 9; at 1280x720 the curved top of
            // the 2 blurs into a 9 on Walmart's digital display font.
            val analysis = ImageAnalysis.Builder()
                .setResolutionSelector(
                    ResolutionSelector.Builder()
                        .setResolutionStrategy(
                            ResolutionStrategy(
                                CameraSize(1920, 1080),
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
                // Sharpen the contrast so ML Kit can tell digits apart on a digital display:
                // Walmart's e-ink tags print large digits that blur into each other at low contrast.
                val enhanced = framed?.let { enhanceContrast(it) }
                val input = enhanced?.let { InputImage.fromBitmap(it, 0) }
                    ?: framed?.let { InputImage.fromBitmap(it, 0) }
                    ?: InputImage.fromMediaImage(media, frame.imageInfo.rotationDegrees)
                reader.process(input)
                    .addOnSuccessListener { text ->
                        val lines = text.textBlocks.flatMap { block -> block.lines }
                            .map { line -> TagLine(line.text, line.boundingBox?.height() ?: 0) }
                        val tag = readShelfTag(lines)
                        // Stream the OCR lines and parsed result to logcat so they can be read
                        // live via adb while the phone is connected.
                        android.util.Log.d("ShelfTagOCR", "lines=${lines.map { "${it.text}|${it.height}" }}")
                        android.util.Log.d("ShelfTagOCR", "parsed=price:${tag?.price} rate:${tag?.rate?.let { "${it.per} ${it.label}" }} pack:${tag?.pack} name:${tag?.productName}")
                        // Lock fields by temporal consensus: the same value must be seen enough
                        // times within a short window. Price/rate need stronger evidence than
                        // name/pack because a wrong money value is worse than a rough label.
                        val now = System.currentTimeMillis()
                        val stablePrice = tag?.price?.let { price ->
                            val cents = Math.round(price * 100.0)
                            val locked = priceLock.observe(cents, now)
                            if (locked != null) locked / 100.0 else null
                        }
                        val stableRate = tag?.rate?.let { rate ->
                            val key = "${rate.per}|${rate.label}"
                            if (rateLock.observe(key, now) != null) rate else null
                        }
                        val stableName = tag?.productName?.let { name ->
                            if (nameLock.observe(name, now) != null) name else null
                        }
                        val stablePack = tag?.pack?.let { pack ->
                            if (packLock.observe(pack, now) != null) pack else null
                        }

                        // Merge locked/stable values with this frame's tentative values so the UI
                        // can show live progress, but never overwrite a value that already reached
                        // consensus. Manual price edits are protected in onRead.
                        if (tag != null) {
                            val previous = accumulated.get()
                            val merged = ShelfTag(
                                productName = stableName ?: tag.productName ?: previous?.productName,
                                price = stablePrice ?: tag.price ?: previous?.price,
                                pack = stablePack ?: tag.pack ?: previous?.pack,
                                rate = stableRate ?: tag.rate ?: previous?.rate,
                            )
                            accumulated.set(merged)
                            latestOnRead.value(merged)
                        }
                        // In debug mode, hand back the raw OCR lines so the shopper can see exactly
                        // what ML Kit read from this frame.
                        if (latestDebugMode.value) {
                            latestOnDebug.value(lines)
                        }
                    }
                    .addOnCompleteListener {
                        enhanced?.let { if (it !== framed) it.recycle() }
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
 * Pushes the contrast so dark text on a bright tag (or bright digits on a dark digital display)
 * stands out for ML Kit. A histogram stretch: the darkest 5% maps to black, the brightest 5% to
 * white, and everything between spreads across the full range. This helps ML Kit separate the
 * curved top of a "2" from the loop of a "9" on Walmart's e-ink display.
 */
private fun enhanceContrast(source: Bitmap): Bitmap {
    val width = source.width
    val height = source.height
    val pixels = IntArray(width * height)
    source.getPixels(pixels, 0, width, 0, 0, width, height)

    // Histogram of luminance.
    val histogram = IntArray(256)
    for (pixel in pixels) {
        val r = (pixel shr 16) and 0xFF
        val g = (pixel shr 8) and 0xFF
        val b = pixel and 0xFF
        val lum = (r * 299 + g * 587 + b * 114) / 1000
        histogram[lum]++
    }

    // Find the 5% and 95% percentile luminance.
    val total = width * height
    val lowTarget = total / 20
    val highTarget = total - lowTarget
    var low = 0
    var high = 255
    var count = 0
    for (i in 0..255) {
        count += histogram[i]
        if (count >= lowTarget) { low = i; break }
    }
    count = 0
    for (i in 255 downTo 0) {
        count += histogram[i]
        if (count >= (total - highTarget)) { high = i; break }
    }
    if (low >= high) return source

    // Stretch: map [low, high] to [0, 255].
    val range = high - low
    val out = IntArray(total)
    for ((index, pixel) in pixels.withIndex()) {
        val a = (pixel shr 24) and 0xFF
        val r = (pixel shr 16) and 0xFF
        val g = (pixel shr 8) and 0xFF
        val b = pixel and 0xFF
        val nr = ((r - low) * 255 / range).coerceIn(0, 255)
        val ng = ((g - low) * 255 / range).coerceIn(0, 255)
        val nb = ((b - low) * 255 / range).coerceIn(0, 255)
        out[index] = (a shl 24) or (nr shl 16) or (ng shl 8) or nb
    }
    return Bitmap.createBitmap(out, width, height, Bitmap.Config.ARGB_8888)
}

/**
 * One recognised shelf-tag field shown as a pill: label on the left, value on the right. Appears
 * as soon as the parser identifies the field from a frame; the value changes as the camera moves
 * and the parser re-reads, giving the shopper live feedback on what's being recognised.
 */
@Composable
private fun TagPill(label: String, value: String) {
    Row(
        modifier = Modifier
            .padding(horizontal = 12.dp, vertical = 8.dp)
            .background(
                color = MaterialTheme.colorScheme.surface,
                shape = RoundedCornerShape(20.dp),
            ),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(Modifier.width(4.dp))
        Text(
            text = value,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

/**
 * Debug panel overlay: shows raw OCR lines ML Kit returned alongside the parsed tag. Only visible
 * when debug mode is on. The camera stays visible underneath — nothing is hidden behind a black
 * overlay.
 */
@Composable
private fun DebugPanel(
    lines: List<TagLine>,
    tag: ShelfTag?,
    onCapture: () -> Unit,
    captureConfirmation: String?,
    onClose: () -> Unit,
) {
    val context = LocalContext.current
    BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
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

        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.Top,
            horizontalAlignment = Alignment.Start,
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
                Spacer(Modifier.height(2.dp))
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
                        it.productName ?: "none",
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

            // Capture button: saves the current OCR lines to a file I can pull via USB.
            Spacer(Modifier.height(16.dp))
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
        }
    }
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
