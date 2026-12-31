package com.ratsey.thelist.data

import androidx.room.withTransaction
import com.ratsey.thelist.receipt.ItemMatcher
import com.ratsey.thelist.sync.SyncPayloads
import kotlinx.coroutines.flow.Flow

/**
 * Single entry point for list mutations. Every write also lands in the sync outbox, so a
 * shared list catches up as soon as the device is online.
 */
class ItemRepository(private val db: AppDatabase) {

    private val dao = db.itemDao()
    private val lines = db.purchaseLineDao()
    private val outbox = db.syncDao()

    fun observeActive(): Flow<List<Item>> = dao.observeActive(Item.DEFAULT_LIST_ID)

    fun observeBasket(): Flow<List<Item>> = dao.observeBasket(Item.DEFAULT_LIST_ID)

    fun observeShelf(): Flow<List<Item>> = dao.observeShelf(Item.DEFAULT_LIST_ID)

    /**
     * What an add actually did, so the UI can say "already on your list" instead of nothing.
     * [AlreadyOnShelf] is the shelf's answer: the version is kept, and asking again changes nothing.
     */
    enum class AddOutcome { Added, Readded, AlreadyListed, AlreadyOnShelf }

    /**
     * Adds a name, or revives the existing row (from the basket or a tombstone) rather than
     * creating a second "Milk". Soft on purpose: a unique index would turn two phones adding
     * the same thing at once into a constraint failure during sync, and merging that is worse
     * than the rare duplicate it prevents.
     *
     * "Milk / Full Fat" arrives as a name and a type in one typed string. They are compared
     * together, so a skimmed milk already on the list no longer answers for the full-fat one.
     */
    suspend fun add(
        raw: String,
        /** Where the new row lives, when it is a second version of a row already placed. */
        storeId: String? = null,
        location: String? = null,
        /**
         * Whether a new row joins the list to buy or is kept on the shelf for next time. A version
         * added from the shelf is a version kept, not an errand: it waits there until it is swiped.
         */
        onList: Boolean = true,
    ): AddOutcome {
        val parsed = ItemNames.parse(raw)
        val now = System.currentTimeMillis()
        val existing = ItemNames.findExisting(dao.live(Item.DEFAULT_LIST_ID), raw)

        if (existing != null && !onList) {
            // Adding to the shelf never moves a row that already exists, either way round: the
            // question was "also keep this version", and the answer is that it is kept.
            return if (existing.onList && existing.completedAt == null) {
                AddOutcome.AlreadyListed
            } else {
                AddOutcome.AlreadyOnShelf
            }
        }

        // A shelf row is off the list with no completion time, so the check needs both flags.
        if (existing != null && existing.onList && existing.completedAt == null) {
            return AddOutcome.AlreadyListed
        }

        if (existing != null) {
            val revived = existing.copy(onList = true, completedAt = null, updatedAt = now)
            db.withTransaction {
                dao.upsert(revived)
                enqueue(revived)
            }
            return AddOutcome.Readded
        }

        val item = Item(
            name = parsed.name,
            variant = parsed.variant,
            onList = onList,
            storeId = storeId,
            location = location,
            createdAt = now,
            updatedAt = now,
        )
        db.withTransaction {
            dao.upsert(item)
            enqueue(item)
        }
        return AddOutcome.Added
    }

    /**
     * A scanned product adds like any other name, but the pack size off the label ("400 g")
     * comes with it into the row's amount, so the shopper does not retype what the code said.
     */
    suspend fun addScanned(name: String, amount: String?): AddOutcome {
        val outcome = add(name)
        if (outcome == AddOutcome.AlreadyListed || amount.isNullOrBlank()) return outcome

        val now = System.currentTimeMillis()
        val trimmedAmount = amount.trim()
        val item = ItemNames.findExisting(dao.live(Item.DEFAULT_LIST_ID), name)
            ?: return outcome
        val updated = item.copy(amount = trimmedAmount, updatedAt = now)
        db.withTransaction {
            dao.setDetails(
                item.id,
                item.name,
                item.storeId,
                item.location,
                item.variant,
                trimmedAmount,
                item.price,
                item.priceUnit,
                now,
            )
            enqueue(updated)
        }
        return outcome
    }

    /**
     * A scan of a row that was typed by hand: the label knows the product's name and pack, which
     * is exactly what the row was missing. Nothing else moves — the id, the shop, the aisle, the
     * price and the version stay, because a scan says which product this is, not which one to buy
     * or what it costs. The pack is a fact about the product, the amount is a decision about the
     * shopping: it fills the amount only when the row has nothing there, so a "2" typed before the
     * shop is still what to buy when the pack turns out to weigh 400 g.
     */
    suspend fun applyScan(item: Item, rawName: String, amount: String?) {
        val parsed = ItemNames.parse(rawName)
        if (parsed.name.isEmpty()) return
        // The row's own version wins: "Milk / Full fat" scanned as "Milk" is still the full-fat
        // milk on the list, and the label's slash is only used when the row has no version yet.
        val variant = item.variant ?: parsed.variant
        val amountText = item.amount?.takeIf { it.isNotBlank() }
            ?: amount?.trim()?.takeIf { it.isNotEmpty() }
        if (parsed.name == item.name && variant == item.variant && amountText == item.amount) return

        val now = System.currentTimeMillis()
        val updated = item.copy(
            name = parsed.name,
            variant = variant,
            amount = amountText,
            updatedAt = now,
        )
        db.withTransaction {
            dao.setDetails(
                item.id, parsed.name, item.storeId, item.location, variant, amountText,
                item.price, item.priceUnit, now,
            )
            enqueue(updated)
        }
    }

    suspend fun complete(item: Item) {
        val now = System.currentTimeMillis()
        val updated = item.copy(completedAt = now, updatedAt = now)
        db.withTransaction {
            dao.complete(item.id, now)
            enqueue(updated)
        }
    }

    suspend fun restore(item: Item) {
        val now = System.currentTimeMillis()
        val updated = item.copy(completedAt = null, updatedAt = now)
        db.withTransaction {
            dao.restore(item.id, now)
            enqueue(updated)
        }
    }

    suspend fun rename(item: Item, name: String, variant: String?) {
        val now = System.currentTimeMillis()
        val trimmedName = name.trim()
        val trimmedVariant = variant?.trim()?.takeIf { it.isNotEmpty() }
        val updated = item.copy(name = trimmedName, variant = trimmedVariant, updatedAt = now)
        db.withTransaction {
            dao.setNameAndVariant(item.id, trimmedName, trimmedVariant, now)
            enqueue(updated)
        }
    }

    /** What making a row a version of another product did. */
    enum class VariantOutcome { Moved, AlreadyTaken }

    /**
     * Makes a row a version of another product: the scanned tea becomes "Tea / Green" instead of a
     * product standing beside the tea. One shelf, one product, its own prices.
     *
     * The prices come with it. History hangs off the product and the type, so the lines this row
     * wrote are restated under the identity it now has — a version that lost the prices it earned
     * would be a new product wearing an old row's shop and aisle. Nothing else moves: the
     * product's other versions keep their own histories.
     */
    suspend fun makeVariant(item: Item, rawName: String, rawVariant: String?): VariantOutcome {
        val name = rawName.trim()
        if (name.isEmpty()) return VariantOutcome.Moved
        val variant = rawVariant?.trim()?.takeIf { it.isNotEmpty() }

        // A product already has this version: two rows with one identity would be one product
        // counted twice, and there is nothing to merge them with here.
        val wanted = ItemNames.productKey(name, variant)
        val taken = dao.live(Item.DEFAULT_LIST_ID).any { other ->
            other.id != item.id && ItemNames.productKey(other.name, other.variant) == wanted
        }
        if (taken) return VariantOutcome.AlreadyTaken

        val now = System.currentTimeMillis()
        val moved = item.copy(name = name, variant = variant, updatedAt = now)
        val rekeyed = lines.forItem(Item.DEFAULT_LIST_ID, item.id).map { line ->
            line.copy(
                productKey = ItemMatcher.productKey(name),
                displayName = name,
                variant = variant,
                updatedAt = now,
            )
        }
        db.withTransaction {
            dao.setNameAndVariant(item.id, name, variant, now)
            rekeyed.forEach { line ->
                lines.upsert(line)
                outbox.enqueue(
                    SyncOp(
                        entity = SyncOp.ENTITY_LINE,
                        entityId = line.id,
                        payload = SyncPayloads.lineJson(line),
                        updatedAt = line.updatedAt,
                    ),
                )
            }
            enqueue(moved)
        }
        return VariantOutcome.Moved
    }

    suspend fun delete(item: Item) {
        val now = System.currentTimeMillis()
        val updated = item.copy(deletedAt = now, updatedAt = now)
        db.withTransaction {
            dao.softDelete(item.id, now)
            enqueue(updated)
        }
    }

    suspend fun restoreAll(items: List<Item>) {
        if (items.isEmpty()) return
        // Stamp the restore as now. The snapshots carry the timestamps from before
        // the action being undone, and last-write-wins would discard this restore
        // wherever that newer op already landed — this device keeps the pre-undo
        // state forever, because sync never redelivers a past sequence.
        val restored = items.map { it.copy(updatedAt = System.currentTimeMillis()) }
        db.withTransaction {
            dao.upsertAll(restored)
            enqueueAll(restored)
        }
    }

    /**
     * Empties the basket onto the shelf instead of deleting it: what you just bought is next
     * week's list, and the row already knows how you spell it and what it cost. Returns the rows
     * as they were, so the clear can be undone.
     */
    suspend fun clearBasket(): List<Item> {
        val bought = dao.basketSnapshot(Item.DEFAULT_LIST_ID)
        if (bought.isEmpty()) return emptyList()

        val now = System.currentTimeMillis()
        val archived = bought.map { it.copy(onList = false, updatedAt = now) }
        db.withTransaction {
            bought.forEach { dao.archive(it.id, now) }
            enqueueAll(archived)
        }
        return bought
    }

    /** Swipe left on either list: off the list, but the row keeps its name, prices and id. */
    suspend fun putAway(item: Item) {
        val now = System.currentTimeMillis()
        val updated = item.copy(onList = false, updatedAt = now)
        db.withTransaction {
            dao.archive(item.id, now)
            enqueue(updated)
        }
    }

    /**
     * Records the details a shopper sets on a row: its product name, the shop and aisle it lives in,
     * which version of it to get, how much to buy and what it should cost. The shop is an id so a rename reaches
     * every row; the aisle, the type and the amount are free text because that is what they are on
     * a sign and in a mouth. Blank text is stored as null so "cleared" and "never said" look the
     * same everywhere, including on the other phone.
     */
    suspend fun setDetails(
        item: Item,
        storeId: String?,
        location: String?,
        variant: String?,
        amount: String?,
        price: Double?,
        priceUnit: String?,
        name: String? = null,
    ) {
        val now = System.currentTimeMillis()
        val updated = ItemDetails.withDetails(
            item = item,
            name = name,
            storeId = storeId,
            location = location,
            variant = variant,
            amount = amount,
            price = price,
            priceUnit = priceUnit,
            now = now,
        )
        db.withTransaction {
            dao.setDetails(
                updated.id, updated.name, updated.storeId, updated.location, updated.variant,
                updated.amount, updated.price, updated.priceUnit, now,
            )
            enqueue(updated)
        }
    }

    /** A shelf row tapped in the sheet: back on the list, to buy, same row. */
    suspend fun bringBack(item: Item, variant: String? = item.variant) {
        val now = System.currentTimeMillis()
        val updated = item.copy(onList = true, completedAt = null, variant = variant, updatedAt = now)
        db.withTransaction {
            dao.bringBack(item.id, now)
            // A version chosen at the swipe rewrites the type on the row that moves.
            if (variant != item.variant) dao.setNameAndVariant(item.id, item.name, variant, now)
            enqueue(updated)
        }
    }

    /**
     * What a row cost, as typed in while shopping. The price is written straight to the row so the
     * list, the shelf and the other phone all agree, and only that one column is touched: the row
     * can be in the basket by the time this runs, and a whole-row write from a stale copy would
     * quietly put it back on the list.
     */
    suspend fun setPrice(itemId: String, price: Double?) {
        val current = dao.byId(itemId) ?: return
        val now = System.currentTimeMillis()
        db.withTransaction {
            dao.setPrice(itemId, price, now)
            enqueue(current.copy(price = price, updatedAt = now))
        }
    }

    suspend fun byId(itemId: String): Item? = dao.byId(itemId)

    suspend fun all(): List<Item> = dao.all(Item.DEFAULT_LIST_ID)

    suspend fun enqueue(item: Item) {
        outbox.enqueue(
            SyncOp(
                entity = SyncOp.ENTITY_ITEM,
                entityId = item.id,
                payload = SyncPayloads.itemJson(item),
                updatedAt = item.updatedAt,
            ),
        )
    }

    suspend fun enqueueAll(items: List<Item>) {
        if (items.isEmpty()) return
        outbox.enqueueAll(
            items.map { item ->
                SyncOp(
                    entity = SyncOp.ENTITY_ITEM,
                    entityId = item.id,
                    payload = SyncPayloads.itemJson(item),
                    updatedAt = item.updatedAt,
                )
            },
        )
    }

}
