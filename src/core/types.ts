/**
 * DeliverPin Core Domain Types
 * Shared across Business and Rider modules so either module can be extracted later.
 */

export type AppBootState =
  | 'initializing'
  | 'unauthenticated'
  | 'authenticated'
  | 'membership_verification'
  | 'business_onboarding'
  | 'rider_onboarding'
  | 'error';

export type MemberRole = 'owner' | 'staff' | 'rider';

export type MemberStatus = 'active' | 'deactivated';

export interface StaffPermissions {
  canManageCustomers: boolean;
  canManageProducts: boolean;
  canManageSales: boolean;
  canManageOrders: boolean;
  canManageDeliveries: boolean;
  canDispatchRiders: boolean;
  canEditBusinessProfile: boolean;
  canViewReports: boolean;
  canUsePos: boolean;
  canManageInventory: boolean;
  canManageExpenses: boolean;
  canImportCsv: boolean;
  canViewFinancialReports: boolean;
}

export const OWNER_PERMISSIONS: StaffPermissions = {
  canManageCustomers: true,
  canManageProducts: true,
  canManageSales: true,
  canManageOrders: true,
  canManageDeliveries: true,
  canDispatchRiders: true,
  canEditBusinessProfile: true,
  canViewReports: true,
  canUsePos: true,
  canManageInventory: true,
  canManageExpenses: true,
  canImportCsv: true,
  canViewFinancialReports: true,
};

export const DEFAULT_STAFF_PERMISSIONS: StaffPermissions = {
  canManageCustomers: true,
  canManageProducts: false,
  canManageSales: true,
  canManageOrders: true,
  canManageDeliveries: true,
  canDispatchRiders: false,
  canEditBusinessProfile: false,
  canViewReports: false,
  canUsePos: false,
  canManageInventory: false,
  canManageExpenses: false,
  canImportCsv: false,
  canViewFinancialReports: false,
};

export const RIDER_PERMISSIONS: StaffPermissions = {
  canManageCustomers: false,
  canManageProducts: false,
  canManageSales: false,
  canManageOrders: false,
  canManageDeliveries: false,
  canDispatchRiders: false,
  canEditBusinessProfile: false,
  canViewReports: false,
  canUsePos: false,
  canManageInventory: false,
  canManageExpenses: false,
  canImportCsv: false,
  canViewFinancialReports: false,
};

/**
 * Normalizes permission objects safely.
 * Missing flags on existing Staff/Rider records ALWAYS default to false (never elevated).
 */
export function normalizeStaffPermissions(
  raw?: Partial<StaffPermissions> | null,
  role?: MemberRole
): StaffPermissions {
  if (role === 'owner') return { ...OWNER_PERMISSIONS };
  if (role === 'rider') return { ...RIDER_PERMISSIONS };
  return {
    canManageCustomers: raw?.canManageCustomers === true,
    canManageProducts: raw?.canManageProducts === true,
    canManageSales: raw?.canManageSales === true,
    canManageOrders: raw?.canManageOrders === true,
    canManageDeliveries: raw?.canManageDeliveries === true,
    canDispatchRiders: raw?.canDispatchRiders === true,
    canEditBusinessProfile: raw?.canEditBusinessProfile === true,
    canViewReports: raw?.canViewReports === true,
    canUsePos: raw?.canUsePos === true,
    canManageInventory: raw?.canManageInventory === true,
    canManageExpenses: raw?.canManageExpenses === true,
    canImportCsv: raw?.canImportCsv === true,
    canViewFinancialReports: raw?.canViewFinancialReports === true,
  };
}

export interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  photoURL?: string;
  phone?: string;
  createdAt: number;
  updatedAt: number;
}

export interface Business {
  id: string;
  name: string;
  category: string;
  ownerUid: string;
  currency: string; // Initial: 'KES'
  country: string;
  county: string;
  town: string;
  neighbourhood: string;
  physicalAddress: string;
  description?: string;
  dispatchExpirySeconds: number; // Default 60, range 30-300
  createdAt: number;
  updatedAt: number;
}

export interface BusinessProfile {
  businessId: string;
  businessName: string;
  logoDataUrl?: string; // Compressed <= 150KB or omitted for Firestore 1MB safety
  description: string;
  tagline: string;
  mission: string;
  vision: string;
  motto: string;
  primaryPhone: string;
  alternativePhone: string;
  whatsapp: string;
  email: string;
  website: string;
  country: string;
  county: string;
  town: string;
  neighbourhood: string;
  physicalAddress: string;
  landmark: string;
  latitude: number | null;
  longitude: number | null;
  socialLinks: {
    instagram?: string;
    facebook?: string;
    x?: string;
    tiktok?: string;
  };
  communicationSettings?: BusinessCommunicationSettings;
  mpesaSettings?: BusinessMpesaSettings;
  updatedAt: number;
  updatedBy: string;
}

export interface BusinessMpesaSettings {
  mode: 'till' | 'paybill' | 'both' | 'none';
  tillNumber?: string;
  paybillNumber?: string;
  paybillAccountPrefix?: string;
  accountDisplayName?: string;
  /** External verification API status — false unless a verified server-side Daraja integration is configured */
  autoVerifyEnabled?: boolean;
  externalRiderAdvanceRequired?: boolean; // Defaults to true
  updatedAt?: number;
}

export interface BusinessCommunicationSettings {
  businessPhone?: string;
  whatsappNumber?: string;
  whatsappVerified?: boolean;
  businessEmail?: string;
  preferredChannel: 'whatsapp' | 'sms' | 'email';
  whatsappMode: 'app_share' | 'cloud_api';
  cloudApiPhoneNumberId?: string;
  requireConsentConfirmation?: boolean;
  updatedAt?: number;
}

export interface DepotLocation {
  businessId: string;
  latitude: number;
  longitude: number;
  accuracyMeters: number | null;
  label: string;
  address: string;
  source: 'gps' | 'manual' | 'search';
  updatedAt: number;
  updatedBy: string;
}

export interface BusinessMembership {
  id: string; // `${businessId}_${uid}`
  businessId: string;
  businessName: string;
  uid: string;
  email: string;
  displayName: string;
  phone?: string;
  role: MemberRole;
  hasRiderAccess?: boolean; // Allows a Staff member to also accept/be assigned deliveries
  status: MemberStatus;
  permissions: StaffPermissions;
  operationalArea?: string;
  invitationId?: string;
  onboardingCompleted: boolean;
  joinedAt: number;
  updatedAt: number;
  removedAt?: number | null;
}

export type InvitationStatus = 'pending' | 'accepted' | 'rejected' | 'expired' | 'revoked';

export type InvitationEmailStatus =
  | 'not_configured'
  | 'queued'
  | 'requested'
  | 'accepted_by_provider'
  | 'sent'
  | 'failed';

export interface BusinessInvitation {
  id: string;
  businessId: string;
  businessName: string;
  invitedByUid: string;
  invitedByName: string;
  inviteeName?: string;
  inviteeEmail: string;
  inviteePhone?: string;
  message?: string;
  role: 'staff' | 'rider';
  hasRiderAccess?: boolean; // True when inviting as "Staff and Rider"
  permissions: StaffPermissions;
  operationalArea?: string;
  tokenHash?: string; // SHA-256 hex digest of unguessable random invite token
  codeHash?: string; // SHA-256 hex digest of normalized short invite code (DPIN-XXXX-XXXX)
  deliveryMethod?: 'invite_code' | 'native_email_link' | 'legacy_server_email';
  maskedEmail?: string;
  emailStatus?: InvitationEmailStatus;
  emailProvider?: string;
  emailProviderMessageId?: string | null;
  emailError?: string | null;
  lastSentAt?: number | null;
  sendCount?: number;
  status: InvitationStatus;
  createdAt: number;
  expiresAt: number;
  respondedAt?: number;
  acceptedByUid?: string;
}

/**
 * Minimal non-PII invitation preview keyed strictly by SHA-256 tokenHash.
 * Never contains raw recipient email, phone number, or full permission grants.
 */
export interface InvitationPreview {
  tokenHash: string;
  entryType?: 'token' | 'code';
  invitationId: string;
  businessId: string;
  businessName: string;
  businessLogoUrl?: string | null;
  invitedByName: string;
  roleLabel: string;
  maskedEmail: string;
  status: InvitationStatus;
  createdAt: number;
  expiresAt: number;
  updatedAt: number;
}

export interface InvitationAuditEvent {
  id: string;
  businessId: string;
  invitationId: string;
  action: 'created' | 'renewed' | 'accepted' | 'declined' | 'revoked' | 'expired';
  actorUid: string;
  actorName: string;
  roleLabel?: string;
  detail: string;
  timestamp: number;
}

export type CustomerCategory =
  | 'Regular Customer'
  | 'Wholesale'
  | 'VIP'
  | 'Credit'
  | 'Shop'
  | 'Home'
  | 'Office'
  | 'Other';

export type PinLabel =
  | 'Shop'
  | 'Main entrance'
  | 'Gate'
  | 'Home'
  | 'Warehouse'
  | 'Other';

export interface CustomerLocationSnapshot {
  latitude: number;
  longitude: number;
  accuracyMeters: number | null;
  address: string;
  neighbourhood: string;
  landmark: string;
  locationDescription: string;
  pinLabel: PinLabel;
  source: 'gps' | 'manual' | 'search' | 'cached_gps';
  capturedAt: number;
}

export interface Customer {
  id: string;
  businessId: string; // 'local' while unauthenticated offline/local
  name: string;
  businessName: string;
  phone: string;
  alternativePhone: string;
  email: string;
  category: CustomerCategory;
  notes: string;
  tags: string[];
  hasPin: boolean;
  latitude: number | null;
  longitude: number | null;
  accuracyMeters: number | null;
  locationSource: 'gps' | 'manual' | 'search' | 'cached_gps' | null;
  pinLabel: PinLabel;
  physicalAddress: string;
  neighbourhood: string;
  landmark: string;
  locationDescription: string;
  // Separate customer location/landmark photo (NEVER overwrites avatar or business logo)
  locationPhoto?: CustomerLocationPhoto | null;
  outstandingBalanceMinor: number; // Integer minor units (cents)
  createdAt: number;
  updatedAt: number;
  createdBy: string;
  updatedBy: string;
  version: number;
  deletedAt?: number | null;
}

export interface CustomerLocationPhoto {
  id: string;
  customerId: string;
  businessId: string;
  /** Inline JPEG data URL (present for staged previews, local-only records, or legacy records). */
  dataUrl?: string;
  /** Small 160px JPEG thumbnail for fast list rendering & offline previews. */
  thumbnailDataUrl: string;
  /** Authoritative Firestore document path: businesses/{businessId}/locationPhotos/{id}. */
  storagePath?: string;
  /** Explicit persistence status so the UI never confuses a local preview with a saved cloud upload. */
  uploadStatus?: 'uploaded' | 'pending_sync' | 'legacy_inline';
  mimeType: 'image/jpeg';
  width: number;
  height: number;
  originalBytes: number;
  compressedBytes: number;
  uploadedBy: string;
  createdAt: number;
  updatedAt: number;
  version: number;
}

export interface StoredLocationPhoto {
  id: string;
  customerId: string;
  businessId: string;
  dataUrl: string;
  thumbnailDataUrl: string;
  mimeType: 'image/jpeg';
  width: number;
  height: number;
  originalBytes: number;
  compressedBytes: number;
  uploadedBy: string;
  createdAt: number;
  updatedAt: number;
  version: number;
}

export interface CustomerLocationHistory {
  id: string;
  businessId: string;
  customerId: string;
  previousLat: number | null;
  previousLng: number | null;
  newLat: number;
  newLng: number;
  accuracyMeters: number | null;
  source: 'gps' | 'manual' | 'search' | 'cached_gps';
  changedBy: string;
  changedByName: string;
  reason: string;
  timestamp: number;
}

export interface Product {
  id: string;
  businessId: string;
  name: string;
  description: string;
  sku: string;
  barcode?: string;
  category: string;
  supplier?: string;
  sellingPriceMinor: number; // Integer minor units (KES cents)
  costPriceMinor: number | null;
  trackInventory: boolean;
  stockQuantity: number | null;
  reorderThreshold?: number | null;
  unit: string;
  imageDataUrl?: string; // Compressed thumbnail if attached
  isFavorite?: boolean;
  active: boolean;
  createdAt: number;
  updatedAt: number;
  updatedBy?: string;
  version: number;
  deletedAt?: number | null;
}

export type PaymentStatus = 'paid' | 'partial' | 'unpaid';
export type PaymentMethod = 'cash' | 'mpesa' | 'bank_transfer' | 'credit' | 'other';
export type PaymentVerificationStatus =
  | 'unverified'
  | 'awaiting_verification'
  | 'verified'
  | 'rejected';

export interface PaymentRecord {
  id: string; // Idempotent payment ID to prevent duplicates on retry
  type?: 'payment' | 'refund'; // Defaults to 'payment' for legacy records
  method: PaymentMethod;
  amountMinor: number; // Always positive minor units; type === 'refund' reverses collected amount
  reference?: string;
  notes?: string;
  recordedBy: string;
  recordedByName?: string;
  recordedAt: number;
  businessId?: string;
  orderId?: string | null;
  saleId?: string | null;
  deliveryId?: string | null;
  source?: 'order' | 'sale' | 'pos' | 'delivery' | 'manual';
  verificationType: 'manual' | 'trusted_api'; // Manual recording or typed reference != live M-Pesa API verification
  verificationStatus?: PaymentVerificationStatus;
  verifiedByUid?: string | null;
  verifiedByName?: string | null;
  verifiedAt?: number | null;
  rejectionReason?: string | null;
  paidDirectlyToBusiness?: boolean;
}

export type HistoricalCostStatus = 'recorded' | 'missing' | 'adjusted';

export interface HistoricalCostAdjustment {
  id: string;
  saleId: string;
  lineItemId: string;
  productId: string | null;
  productName: string;
  quantity: number;
  previousUnitCostMinor: number | null;
  newUnitCostMinor: number;
  reason: string;
  adjustedByUid: string;
  adjustedByName: string;
  adjustedAt: number;
}

export interface SaleLineItem {
  id: string;
  productId: string | null; // null for custom item
  sku?: string;
  name: string;
  unit: string;
  quantity: number;
  unitPriceMinor: number;
  unitCostMinorSnapshot?: number | null; // Historical unit cost snapshot at time of sale (null if unknown)
  /** Preserved original snapshot before the first historical cost adjustment (null if originally missing) */
  originalUnitCostMinorSnapshot?: number | null;
  /** Accounting-only adjusted historical unit cost (never alters product purchase cost or inventory) */
  adjustedUnitCostMinor?: number | null;
  costAdjustedAt?: number | null;
  costAdjustedBy?: string | null;
  costAdjustedByName?: string | null;
  costAdjustmentReason?: string | null;
  discountMinor?: number;
  lineTotalMinor: number;
}

export type SaleSource = 'standard' | 'pos' | 'csv_import' | 'order_conversion';
export type LocalSyncBadge = 'saved_locally' | 'pending_sync' | 'synced' | 'sync_failed' | 'conflict';

export interface Sale {
  id: string;
  businessId: string;
  saleNumber: string;
  receiptNumber?: string;
  customerId: string | null;
  customerName: string;
  items: SaleLineItem[];
  subtotalMinor: number;
  discountMinor: number;
  totalMinor: number;
  amountPaidMinor: number;
  amountReceivedMinor?: number; // Cash/tendered amount before change due
  changeDueMinor?: number;
  paymentStatus: PaymentStatus;
  paymentMethod: PaymentMethod;
  mpesaReference?: string;
  paymentHistory?: PaymentRecord[];
  splitPayments?: PaymentRecord[];
  source?: SaleSource;
  orderId?: string | null;
  orderNumber?: string | null;
  deliveryId?: string | null;
  convertedAt?: number | null;
  convertedBy?: string | null;
  inventoryDeducted?: boolean;
  missingCostFlag?: boolean; // True when one or more items lack a recorded or adjusted historical cost
  hasMissingCost?: boolean;
  missingCostItemCount?: number;
  costAdjustmentHistory?: HistoricalCostAdjustment[];
  /** Actual business transaction timestamp (falls back to createdAt for existing records) */
  saleDate?: number;
  createdByName?: string;
  notes: string;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
  version: number;
  deletedAt?: number | null;
}

export type InventoryMovementType =
  | 'opening_stock'
  | 'purchase'
  | 'sale'
  | 'customer_return'
  | 'damaged'
  | 'adjustment';

export interface InventoryMovement {
  id: string; // Unique movement ID for idempotency & duplicate prevention
  businessId: string;
  productId: string;
  productName: string;
  sku?: string;
  type: InventoryMovementType;
  quantityDelta: number; // Positive for stock in, negative for stock out
  previousStock: number | null;
  newStock: number | null;
  unitCostMinorSnapshot: number | null; // Preserved cost snapshot at time of movement
  referenceType?: 'sale' | 'order' | 'purchase' | 'csv_import' | 'manual';
  referenceId?: string | null;
  reason: string;
  supplier?: string;
  actorUid: string;
  actorName: string;
  timestamp: number;
  updatedAt: number;
  version: number;
}

export const EXPENSE_CATEGORIES = [
  'Rent',
  'Transport',
  'Fuel',
  'Utilities',
  'Salaries',
  'Packaging',
  'Marketing',
  'Repairs',
  'Communication',
  'Bank charges',
  'Other',
] as const;

export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

export type ExpenseScope = 'business' | 'personal';

export interface Expense {
  id: string;
  businessId: string;
  name: string;
  category: ExpenseCategory;
  /** Defaults to 'business' when absent so legacy records remain operating expenses */
  expenseScope?: ExpenseScope;
  amountMinor: number;
  expenseDate: number; // Epoch ms
  paymentMethod: PaymentMethod;
  supplier: string;
  description: string;
  referenceNumber: string;
  receiptDataUrl?: string; // Compressed receipt image if attached (<= 180KB)
  receiptName?: string;
  createdBy: string;
  createdByName?: string;
  createdAt: number;
  updatedAt: number;
  version: number;
  deletedAt?: number | null;
}

export type CsvImportEntityType = 'products' | 'customers' | 'historical_sales';

export interface CsvImportRecord {
  id: string;
  businessId: string;
  entityType: CsvImportEntityType;
  fileName: string;
  totalRows: number;
  importedCount: number;
  skippedCount: number;
  errorCount: number;
  missingCostCount?: number;
  status: 'completed' | 'partial' | 'failed';
  summaryNotes: string;
  importedByUid: string;
  importedByName: string;
  timestamp: number;
  updatedAt: number;
}

export interface SupportAttachmentMeta {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  previewDataUrl?: string;
}

export interface SupportReport {
  id: string;
  errorCode: string; // DP-ERR-YYYY-NNNNNN
  businessId: string | null;
  userUid: string | null;
  userName?: string;
  category: 'bug' | 'sync' | 'pos' | 'delivery' | 'account' | 'other';
  description: string;
  diagnostics: Record<string, string | number | boolean | null>;
  attachments: SupportAttachmentMeta[];
  status: 'saved_locally' | 'pending_sync' | 'submitted' | 'failed';
  createdAt: number;
  updatedAt: number;
}

export type OrderStatus = 'draft' | 'confirmed' | 'in_delivery' | 'fulfilled' | 'cancelled';

export interface Order {
  id: string;
  businessId: string;
  orderNumber: string;
  customerId: string;
  customerName: string;
  items: SaleLineItem[];
  subtotalMinor?: number;
  discountMinor?: number;
  totalMinor: number;
  amountPaidMinor?: number;
  paymentStatus?: PaymentStatus;
  paymentVerificationStatus?: PaymentVerificationStatus;
  paymentHistory?: PaymentRecord[];
  deliveryInstructions?: string;
  status: OrderStatus;
  deliveryRequired: boolean;
  deliveryId: string | null;
  saleId: string | null;
  saleNumber?: string | null;
  fulfilledAt?: number | null;
  fulfilledBy?: string | null;
  convertedAt?: number | null;
  convertedBy?: string | null;
  cancelledAt?: number | null;
  cancelledBy?: string | null;
  cancelReason?: string | null;
  deliveryCompletedAt?: number | null;
  inventoryDeducted?: boolean;
  /** Actual business order timestamp (falls back to createdAt for existing records) */
  orderDate?: number;
  notes: string;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
  version: number;
  deletedAt?: number | null;
}

export type DeliveryStatus =
  | 'unassigned'
  | 'offered'
  | 'assigned'
  | 'pending_acceptance'
  | 'accepted'
  | 'in_progress'
  | 'arrived'
  | 'handover_confirmed'
  | 'payment_pending_verification'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'expired'
  | 'reassigned';

export type AssignmentMode = 'owner_self' | 'specific_rider' | 'auto_broadcast' | 'external_rider';

export type RiderRelationship = 'owner_self' | 'internal_member' | 'external_rider';

export type DeliveryOutcome =
  | 'completed'
  | 'customer_refused_payment'
  | 'customer_unavailable'
  | 'delivery_unsuccessful';

export type DeliveryCollectionOutcome =
  | 'full'
  | 'partial'
  | 'none'
  | 'already_paid'
  | 'paid_direct_to_business'
  | 'awaiting_verification'
  | 'refused';

export interface DeliveryCollectionRecord {
  id: string; // Idempotent payment/collection ID
  businessId: string;
  deliveryId: string;
  orderId: string | null;
  customerId: string;
  method: Exclude<PaymentMethod, 'credit'>;
  amountMinor: number; // >= 0 minor units (0 allowed only for explicit zero-collection outcome)
  reference?: string;
  notes?: string;
  outcome: DeliveryCollectionOutcome;
  deliveryOutcome: DeliveryOutcome;
  recordedBy: string;
  recordedByName: string;
  recordedAt: number;
  verificationType: 'manual' | 'trusted_api';
  verificationStatus?: PaymentVerificationStatus;
  paidDirectlyToBusiness?: boolean;
  reconciledAt?: number | null;
  reconciledSaleId?: string | null;
}

/**
 * Privacy-safe independent (external) rider catalog profile.
 * Never stores raw email, phone number, private financials, or business records.
 */
export interface ExternalRiderProfile {
  uid: string;
  displayName: string;
  vehicleType: 'motorbike' | 'bicycle' | 'car' | 'van' | 'foot';
  serviceAreas: string[];
  baseDeliveryFeeMinor: number;
  verified: boolean;
  availabilityState: RiderAvailabilityState;
  completedDeliveries: number;
  updatedAt: number;
}

export type ExternalOfferStatus = 'offered' | 'accepted' | 'declined' | 'expired' | 'cancelled';

/**
 * Minimal privacy-safe delivery offer sent to a specific independent rider.
 * Contains NO product list, order financials, or full customer contact details until accepted.
 */
export interface ExternalDeliveryOffer {
  id: string;
  businessId: string;
  businessName: string;
  deliveryId: string;
  deliveryNumber: string;
  orderId: string | null;
  orderNumber: string | null;
  externalRiderUid: string;
  externalRiderName: string;
  customerFirstNameOrLabel: string;
  neighbourhood: string;
  landmark: string;
  instructions: string;
  deliveryFeeMinor: number;
  requiresAdvancePayment: true;
  advancePaymentVerified: boolean;
  status: ExternalOfferStatus;
  expiresAt: number;
  createdByUid: string;
  createdByName: string;
  createdAt: number;
  respondedAt?: number | null;
  updatedAt: number;
  /** Revealed ONLY after the external rider explicitly accepts the offer */
  acceptedDestination?: {
    customerName: string;
    customerPhone: string;
    address: string;
    latitude: number;
    longitude: number;
    pinLabel: string;
  } | null;
}

export interface Delivery {
  id: string;
  businessId: string;
  deliveryNumber: string;
  customerId: string;
  customerName: string;
  customerPhone: string;
  orderId: string | null;
  orderNumber?: string | null;
  orderTotalMinor?: number | null;
  orderAmountPaidMinor?: number | null;
  // Destination snapshot — NEVER mutated silently when customer permanent pin changes
  destinationSnapshot: CustomerLocationSnapshot | null;
  destinationLocked: boolean;
  instructions: string;
  status: DeliveryStatus;
  assignmentMode: AssignmentMode | null;
  riderRelation?: RiderRelationship | null;
  assignedToUid: string | null;
  assignedToName: string | null;
  assignedToRole: MemberRole | null;
  externalRiderUid?: string | null;
  externalOfferId?: string | null;
  deliveryFeeMinor?: number | null;
  deliveryFeeExpenseId?: string | null;
  requiresAdvancePayment?: boolean;
  advancePaymentVerified?: boolean;
  paymentVerificationStatus?: PaymentVerificationStatus;
  dispatchBlockedReason?: string | null;
  activeDispatchId: string | null;
  acceptanceDeadlineSeconds?: number | null;
  acceptanceDeadlineAt?: number | null;
  scheduledAt: number | null;
  acceptedAt: number | null;
  startedAt: number | null;
  completedAt: number | null;
  completionNotes: string;
  recipientConfirmationName: string;
  amountToCollectMinor: number;
  // In-app GPS arrival metadata (non-sensitive operational coordinates of arrival confirmation)
  arrivalRadiusMeters?: number | null;
  gpsArrivalAt?: number | null;
  gpsArrivalLat?: number | null;
  gpsArrivalLng?: number | null;
  gpsArrivalAccuracyMeters?: number | null;
  gpsArrivalDistanceMeters?: number | null;
  handoverConfirmedAt?: number | null;
  deliveryOutcome?: DeliveryOutcome | null;
  collectionOutcome?: DeliveryCollectionOutcome | null;
  collectedTotalMinor?: number | null;
  collectionPendingReconciliation?: boolean;
  reconciledAt?: number | null;
  reconciledSaleId?: string | null;
  reconciliationError?: string | null;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
  version: number;
  deletedAt?: number | null;
}

export interface DeliveryAssignmentHistory {
  id: string;
  businessId: string;
  deliveryId: string;
  action:
    | 'assigned'
    | 'offered'
    | 'accepted'
    | 'declined'
    | 'expired'
    | 'reassigned'
    | 'owner_self'
    | 'started'
    | 'arrived'
    | 'handover_confirmed'
    | 'payment_submitted'
    | 'payment_verified'
    | 'payment_rejected'
    | 'completed'
    | 'failed'
    | 'cancelled';
  mode: AssignmentMode | null;
  actorUid: string;
  actorName: string;
  assigneeUid: string | null;
  assigneeName: string | null;
  deadlineAt?: number | null;
  attemptNumber?: number | null;
  reason: string;
  timestamp: number;
}

export type RiderAvailabilityState = 'available' | 'busy' | 'unavailable' | 'offline';

export interface RiderAvailability {
  id?: string; // Composite key `${businessId}_${uid}` to prevent cross-business overwrite in IndexedDB
  uid: string;
  businessId: string;
  displayName: string;
  email: string;
  phone: string;
  state: RiderAvailabilityState;
  activeDeliveryId: string | null;
  lastHeartbeatAt: number;
  updatedAt: number;
}

export function getRiderAvailabilityId(businessId: string, uid: string): string {
  return `${businessId}_${uid}`;
}

export type DispatchStatus = 'open' | 'accepted' | 'all_declined' | 'expired' | 'cancelled';

export interface DeliveryDispatch {
  id: string;
  businessId: string;
  deliveryId: string;
  deliveryNumber: string;
  customerName: string;
  destinationLabel: string;
  instructions: string;
  createdByUid: string;
  createdByName: string;
  expirySeconds: number;
  createdAt: number;
  expiresAt: number;
  status: DispatchStatus;
  winnerUid: string | null;
  winnerName: string | null;
  acceptedAt: number | null;
  recipientUids: string[];
  declinedUids: string[];
}

export interface DispatchAuditEvent {
  id: string;
  businessId: string;
  deliveryId: string;
  dispatchId: string | null;
  eventType: string;
  actorUid: string;
  actorName: string;
  detail: string;
  timestamp: number;
}

export type NotificationCategory =
  | 'new_orders'
  | 'delivery_assignments'
  | 'delivery_progress'
  | 'arrival_alerts'
  | 'payment_updates'
  | 'reconciliation_updates'
  | 'business_activity'
  | 'low_stock_alerts';

export type NotificationTargetScreen =
  | 'home'
  | 'customers'
  | 'deliveries'
  | 'delivery_detail'
  | 'delivery_arrival'
  | 'sales_orders'
  | 'sales_sales'
  | 'sales_inventory'
  | 'sales_reports'
  | 'account_notifications'
  | 'account_team';

export interface NotificationPreferences {
  new_orders: boolean;
  delivery_assignments: boolean;
  delivery_progress: boolean;
  arrival_alerts: boolean;
  payment_updates: boolean;
  reconciliation_updates: boolean;
  business_activity: boolean;
  low_stock_alerts: boolean;
  soundEnabled: boolean;
  vibrationEnabled: boolean;
  updatedAt: number;
}

export interface DevicePushToken {
  deviceId: string;
  uid: string;
  token: string;
  platform: 'android' | 'web';
  businessIds: string[];
  appVersion?: string;
  active: boolean;
  createdAt: number;
  updatedAt: number;
  lastRefreshedAt: number;
}

export interface NotificationDeepLinkPayload {
  id?: string;
  dedupeKey?: string;
  type: OperationalNotification['type'];
  category?: NotificationCategory;
  businessId: string;
  deliveryId?: string;
  orderId?: string;
  saleId?: string;
  productId?: string;
  dispatchId?: string;
  targetScreen?: NotificationTargetScreen;
  title?: string;
  body?: string;
}

export interface OperationalNotification {
  id: string;
  businessId: string;
  targetUid: string | 'owners';
  type:
    | 'delivery_request'
    | 'delivery_offered'
    | 'delivery_accepted'
    | 'delivery_declined'
    | 'delivery_assigned'
    | 'delivery_reassigned'
    | 'delivery_cancelled'
    | 'delivery_started'
    | 'delivery_arrived'
    | 'handover_completed'
    | 'handover_failed'
    | 'dispatch_expired'
    | 'all_declined'
    | 'new_order'
    | 'order_assigned'
    | 'order_cancelled'
    | 'order_refunded'
    | 'payment_recorded'
    | 'payment_submitted'
    | 'payment_verified'
    | 'payment_rejected'
    | 'reconciliation_required'
    | 'reconciliation_completed'
    | 'reconciliation_attention'
    | 'low_stock'
    | 'invitation'
    | 'status_change'
    | 'test_notification';
  title: string;
  body: string;
  category?: NotificationCategory;
  dedupeKey?: string;
  targetScreen?: NotificationTargetScreen;
  deliveryId?: string;
  dispatchId?: string;
  orderId?: string;
  saleId?: string;
  productId?: string;
  read: boolean;
  createdAt: number;
}

export type SyncEntityType =
  | 'locationPhotos'
  | 'customers'
  | 'locationHistory'
  | 'products'
  | 'inventoryMovements'
  | 'sales'
  | 'orders'
  | 'expenses'
  | 'csvImports'
  | 'deliveries'
  | 'deliveryCollections'
  | 'businessProfile'
  | 'depotLocation'
  | 'assignmentHistory'
  | 'communicationLogs';

export type SyncOperationKind = 'upsert' | 'delete';

export interface SyncQueueItem {
  operationId: string; // Idempotent unique key
  businessId: string;
  entityType: SyncEntityType;
  entityId: string;
  operation: SyncOperationKind;
  payload: unknown;
  dependsOnEntityIds?: string[]; // Dependency ordering
  createdAt: number;
  attempts: number;
  nextRetryAt: number;
  lastError: string | null;
}

export interface CachedSessionContext {
  id: 'active_session';
  uid: string;
  email: string;
  displayName: string;
  photoURL?: string;
  lastBusinessId: string | null;
  lastAuthenticatedAt: number;
}

export type OfflineDbEntityKey =
  | 'customers'
  | 'locationHistory'
  | 'products'
  | 'inventoryMovements'
  | 'sales'
  | 'orders'
  | 'expenses'
  | 'csvImports'
  | 'deliveries'
  | 'members'
  | 'invitations'
  | 'riderAvailability'
  | 'assignmentHistory'
  | 'businessProfile'
  | 'depotLocation';

export interface SyncCheckpoint {
  id: string; // `${businessId}_${entityKey}`
  businessId: string;
  entityKey: OfflineDbEntityKey;
  lastDocId: string | null;
  lastUpdatedAt: number;
  downloadedCount: number;
  initialComplete: boolean;
  lastSyncedAt: number | null;
  lastError: string | null;
}

export interface ConflictRecord {
  id: string; // `${businessId}_${entityType}_${entityId}`
  businessId: string;
  entityType: SyncEntityType;
  entityId: string;
  localRecord: unknown;
  remoteRecord: unknown;
  localVersion: number;
  remoteVersion: number;
  localUpdatedAt: number;
  remoteUpdatedAt: number;
  detectedAt: number;
  resolvedAt?: number | null;
  resolution?: 'local' | 'remote' | null;
}

export type CommunicationChannel = 'sms' | 'whatsapp' | 'email' | 'share_sheet' | 'other';

export type CommunicationStatus =
  | 'prepared'
  | 'app_opened'
  | 'returned_from_share'
  | 'submitted'
  | 'accepted_by_provider'
  | 'provider_confirmed'
  | 'delivered'
  | 'read'
  | 'failed';

export interface DeliveryCommunicationLog {
  id: string;
  businessId: string;
  deliveryId: string;
  recipientName: string;
  recipientContact: string;
  channel: CommunicationChannel;
  method?: 'app_share' | 'cloud_api';
  providerMessageId?: string | null;
  errorMessage?: string | null;
  initiatedByUid: string;
  initiatedByName: string;
  messagePreview: string;
  status: CommunicationStatus;
  offlinePendingSync?: boolean;
  timestamp: number;
}

export interface OfflineDatabaseStatus {
  state: 'idle' | 'downloading' | 'complete' | 'incomplete' | 'error';
  totalDownloaded: number;
  currentEntity: string | null;
  lastFullSyncAt: number | null;
  lastError: string | null;
  storageWarning: string | null;
  counts: {
    customers: number;
    locationHistory: number;
    products: number;
    inventoryMovements: number;
    sales: number;
    orders: number;
    expenses: number;
    csvImports: number;
    deliveries: number;
    members: number;
    invitations: number;
    riderAvailability: number;
    assignmentHistory: number;
    communicationLogs: number;
  };
  quotaUsedBytes: number | null;
  quotaTotalBytes: number | null;
}

export type OfflineRegionDetailLevel = 'basic' | 'standard' | 'detailed';

export interface OfflineRegionInfo {
  id: string;
  name: string;
  description: string;
  placeType?: string;
  country?: string;
  adminRegion?: string;
  isCustom?: boolean;
  detailLevel?: OfflineRegionDetailLevel;
  approxAreaKm2?: number;
  estimatedSizeBytes?: number;
  bounds: [[number, number], [number, number]]; // [[south, west], [north, east]]
  zoomLevels: number[];
  cachedTileCount: number;
  totalEstimatedTiles: number;
  downloadedAt: number | null;
  hasRoadGraph: false; // Web/PWA cannot download native GraphHopper/Valhalla routing graphs yet
}

export type ThemeMode = 'light' | 'dark' | 'system';

export type TextSizePreset = 'small' | 'default' | 'large' | 'xlarge';

export type WhatsAppAppPreference = 'whatsapp' | 'whatsapp_business' | 'ask';

export interface PosPreferences {
  defaultPaymentMethod: PaymentMethod;
  defaultSplitMode: boolean;
  defaultAllowNegativeStock: boolean;
  defaultMobilePane: 'catalog' | 'cart';
  quickCashAmounts: number[];
  defaultReceiptNote: string;
}

export interface AppSettings {
  id: 'app_settings';
  hasSavedPinBefore: boolean;
  authInviteDismissedAt: number | null;
  authInviteShownCount: number;
  wasOfflineBeforeOnline: boolean;
  lastActiveBusinessId: string | null;
  theme: ThemeMode;
  textSize?: TextSizePreset;
  distanceUnit: 'km';
  currency: 'KES';
  navigationApp: 'google_maps' | 'osm';
  preferredWhatsAppApp?: WhatsAppAppPreference;
  posPreferencesByBusiness?: Record<string, PosPreferences>;
  soundAlertsEnabled: boolean;
  notificationPreferences?: NotificationPreferences;
  localMigrationPromptedForBusinessIds: string[];
}

export interface GpsFix {
  latitude: number;
  longitude: number;
  accuracyMeters: number | null;
  timestamp: number;
  isCached: boolean;
}

export interface RouteStop {
  id: string;
  label: string;
  customerName: string;
  deliveryId?: string;
  latitude: number;
  longitude: number;
}

export interface ComputedRouteResult {
  geometry: [number, number][]; // [lat, lng] polyline from real OSRM road network
  distanceMeters: number;
  durationSeconds: number;
  legs: {
    distanceMeters: number;
    durationSeconds: number;
  }[];
  provider: 'OSRM (OpenStreetMap road network)';
  computedAt: number;
}
