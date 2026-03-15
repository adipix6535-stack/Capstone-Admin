"use client";
import { useEffect, useState, useMemo, useRef } from "react";
import Image from "next/image";
import { app } from "@/firebaseConfig";
import {
  getFirestore,
  collection,
  getDocs,
  updateDoc,
  doc,
  addDoc,
  deleteDoc,
  setDoc,
  query,
  where,
  collectionGroup,
  orderBy,
} from "firebase/firestore";
import { getAuth, signOut } from "firebase/auth";
import { useRouter } from "next/navigation";
import { getStorage, ref, uploadBytes, getDownloadURL } from "firebase/storage";

const db = getFirestore(app);
const storage = getStorage(app);
const auth = getAuth(app);
const FALLBACK_IMAGE_URL = "/images/generic-product-image.png";

// ====================================================================
// ## 0. Type Definitions and Utility Functions
// ====================================================================
type OrderStatus =
  | "Pending"
  | "Assigned"
  | "Processing"
  | "Ready to Dispatch"
  | "Out for Delivery"
  | "Delivered"
  | "Cancelled";

type DashboardView =
  | "products"
  | "categories"
  | "customers"
  | "delivery"
  | "orders"
  | "earnings"
  | "dboyBasket";

interface Product {
  id?: string;
  name: string;
  imageUrl: string;
  price: number;
  originalPrice: number;
  quantity: number;
  weight: number; // in grams
  weightUnit: "g" | "kg";
  description: string;
  category: string; // Category ID reference
  updatedAt?: Date;
  createdAt?: Date;
}

interface Category {
  id?: string;
  name: string;
  description: string;
  imageUrl: string;
  productCount: number;
  updatedAt?: Date;
  createdAt?: Date;
}

interface OrderItem {
  id: string;
  imageUrl: string;
  name: string;
  price: number;
  quantity: number;
  weight: number; // in grams
}

interface Order {
  id?: string;
  userId: string;
  deliveryAddress: string;
  name: string;
  phone: string;
  items: OrderItem[]; // Use OrderItem interface for clarity
  totalAmount: number;
  totalWeight: number; // total weight in grams
  status: OrderStatus;
  orderDate: string;
  deliveryBoyId?: string;
  deliveryBoyName?: string;
  areaCode?: string; // New field for grouping
}

interface Customer {
  id?: string;
  name: string;
  email: string;
  phone: string;
  address: string;
}

interface DeliveryBoy {
  id?: string;
  name: string;
  phone: string;
  status: "Active" | "Inactive" | "On Delivery";
  basket?: {
    orderId: string;
    userId: string;
    name: string;
    address: string;
    totalAmount: number;
    weight: number;
  }[];
}

interface DeliveryBasket {
  areaCode: string;
  basketId: string;
  totalItems: number;
  totalWeight: number; // in grams
  orders: Order[];
}

// 🔥 ADD YOUR IMGBB API KEY HERE
const IMGBB_API_KEY = "810178a2497b6ece3e065022d318e6c6"; // Get from api.imgbb.com

// --- Status Color Utilities ---
const getStatusColor = (status: OrderStatus) => {
  switch (status) {
    case "Delivered":
      return "bg-green-100 text-green-800";
    case "Out for Delivery":
      return "bg-blue-100 text-blue-800";
    case "Processing":
      return "bg-yellow-100 text-yellow-800";
    case "Cancelled":
      return "bg-red-100 text-red-800";
    case "Ready to Dispatch":
      return "bg-purple-100 text-purple-800";
    case "Assigned":
      return "bg-indigo-100 text-indigo-800";
    default:
      return "bg-gray-100 text-gray-800";
  }
};

const getDboyStatusColor = (status: DeliveryBoy["status"]) => {
  switch (status) {
    case "Active":
      return "bg-green-100 text-green-800";
    case "On Delivery":
      return "bg-yellow-100 text-yellow-800";
    default:
      return "bg-red-100 text-red-800";
  }
};

// IMPROVED: Area code extraction to handle the provided data structure
const getAreaCode = (
  deliveryAddress: string,
  areaCodeField: string | undefined
): string => {
  // 1. Check if areaCode field is directly available (as per your data structure hint)
  if (areaCodeField && areaCodeField !== "UNKNOWN") {
    return areaCodeField;
  }

  // 2. Fallback to extracting from address/pincode (from your original logic)
  if (!deliveryAddress) return "UNKNOWN";

  const parts = deliveryAddress.split(",").map((part) => part.trim());
  if (parts.length > 0) {
    const lastPart = parts[parts.length - 1];
    const pincodeMatch = lastPart.match(/\b\d{6}\b/);
    if (pincodeMatch) {
      return `AREA_${pincodeMatch[0]}`; // Prefixing for uniqueness
    }
  }
  // Fallback to a hash or substring if no pincode is found
  return `AREA_${deliveryAddress.substring(0, 5).toUpperCase()}`;
};

// Utility to convert grams to kg for display
const formatWeight = (grams: number) => {
  if (grams >= 1000) {
    return `${(grams / 1000).toFixed(2)} kg`;
  }
  return `${grams} g`;
};

// Format currency as Indian Rupees
const formatCurrency = (amount: number) => {
  return `₹${amount.toFixed(2)}`;
};

// ====================================================================
// ## AdminDashboard Component
// ====================================================================
export default function AdminDashboard() {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const categoryFileInputRef = useRef<HTMLInputElement>(null);
  const productFileInputRef = useRef<HTMLInputElement>(null);

  // --- State Management ---
  const [currentView, setCurrentView] =
    useState<DashboardView>("products");
  const [loading, setLoading] = useState(false);
  const [notification, setNotification] = useState<{
    message: string;
    type: "success" | "error" | "info";
  } | null>(null);
  const [orderListAutoRefresh, setOrderListAutoRefresh] = useState(true); // NEW: Auto refresh for order list only
  const [orderRefreshIntervalId, setOrderRefreshIntervalId] = useState<NodeJS.Timeout | null>(null); // NEW: Store interval ID

  // Data states
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [deliveryBoys, setDeliveryBoys] = useState<DeliveryBoy[]>([]);
  const [deliveryBaskets, setDeliveryBaskets] = useState<DeliveryBasket[]>([]);

  // Category form states
  const [categoryForm, setCategoryForm] = useState<Category>({
    name: "",
    description: "",
    imageUrl: "",
    productCount: 0,
  });
  const [editingCategory, setEditingCategory] = useState<Category | null>(null);
  const [selectedCategoryImageFile, setSelectedCategoryImageFile] = useState<File | null>(null);
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);

  // Product form states
  const [productForm, setProductForm] = useState<Product>({
    name: "",
    imageUrl: "",
    price: 0,
    originalPrice: 0,
    quantity: 0,
    weight: 1000,
    weightUnit: "g",
    description: "",
    category: "",
  });
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [selectedProductImageFile, setSelectedProductImageFile] = useState<File | null>(null);

  // Delivery Boy form states
  const [newDboyName, setNewDboyName] = useState("");
  const [newDboyPhone, setNewDboyPhone] = useState("");
  const [editingDboy, setEditingDboy] = useState<DeliveryBoy | null>(null);

  // NEW STATE: For basket assignment
  const [selectedBasketDeliveryBoy, setSelectedBasketDeliveryBoy] = useState<
    Record<string, { id: string; name: string }>
  >({});

  const showNotification = (
    message: string,
    type: "success" | "error" | "info" = "info"
  ) => {
    setNotification({ message, type });
    setTimeout(() => setNotification(null), 4500);
  };

  // 🔥 NEW: ImgBB Upload Function
  const uploadToImgBB = async (file: File): Promise<string> => {
    if (!IMGBB_API_KEY || IMGBB_API_KEY === "YOUR_IMGBB_API_KEY_HERE") {
      throw new Error("Please add your ImgBB API key. Get it from api.imgbb.com");
    }

    const formData = new FormData();
    formData.append("image", file);
    
    try {
      const response = await fetch(
        `https://api.imgbb.com/1/upload?key=${IMGBB_API_KEY}`,
        {
          method: "POST",
          body: formData,
        }
      );
      
      const data = await response.json();
      
      if (data.success) {
        return data.data.url; // Returns the direct image URL
      } else {
        throw new Error(data.error?.message || "ImgBB upload failed");
      }
    } catch (error) {
      console.error("ImgBB upload error:", error);
      throw error;
    }
  };

  // UPDATED: Function to handle image upload (now uses ImgBB)
  const handleImageUpload = async (file: File, folder: "products" | "categories"): Promise<string> => {
    try {
      // Use ImgBB for fast uploads
      return await uploadToImgBB(file);
    } catch (error) {
      console.error(`Error uploading ${folder} image:`, error);
      showNotification("Image upload failed. Please try again.", "error");
      throw error;
    }
  };

  // 🔥 NEW: Quick Image URLs for testing
  const QUICK_IMAGE_URLS = [
    { name: "Fruits", url: "https://images.unsplash.com/photo-1610832958506-aa56368176cf" },
    { name: "Vegetables", url: "https://images.unsplash.com/photo-1592924357228-91a4daadcfea" },
    { name: "Dairy", url: "https://images.unsplash.com/photo-1550583724-b2692b85b150" },
    { name: "Bakery", url: "https://images.unsplash.com/photo-1509440159596-0249088772ff" },
    { name: "Beverages", url: "https://images.unsplash.com/photo-1513558161293-cdaf765ed2fd" },
  ];

  // UPDATED: Utility to safely convert and normalize Firestore Order data
  const safeData = (data: any): Order => {
    const dateData = data?.createdAt || data?.date || data?.updatedAt;
    const dateString = dateData
      ? dateData.seconds
        ? new Date(dateData.seconds * 1000).toLocaleString()
        : new Date(dateData).toLocaleString()
      : "N/A";

    const customerName = data.location?.name || data.name || "Unknown Customer";
    const customerPhone = data.location?.phone || data.phone || "N/A";
    const deliveryAddress = data.deliveryAddress || "N/A";
    const items = (Array.isArray(data.items) ? data.items : []) as OrderItem[];

    // Calculate total weight from items (re-calculate for robustness)
    const totalWeight = items.reduce((sum: number, item: any) => {
      const itemWeight = item.weight || 0;
      const itemQuantity = item.quantity || 0;
      return sum + itemWeight * itemQuantity;
    }, 0);

    const currentStatus = data.status as OrderStatus;
    const finalStatus =
      data.deliveryBoyId &&
      currentStatus !== "Delivered" &&
      currentStatus !== "Cancelled"
        ? "Assigned"
        : currentStatus || "Pending";

    // Extract area code using the helper function
    const areaCode = getAreaCode(deliveryAddress, data.areaCode);

    return {
      id: data.id,
      userId: data.userId || "N/A",
      name: customerName,
      phone: customerPhone,
      deliveryAddress: deliveryAddress,
      items: items,
      totalAmount: Number(data.totalAmount || 0),
      totalWeight: totalWeight,
      status: finalStatus,
      orderDate: dateString,
      deliveryBoyId: data.deliveryBoyId,
      deliveryBoyName: data.deliveryBoyName,
      areaCode: areaCode,
    };
  };

  // UPDATED function to safely map DeliveryBoy data and fetch basket subcollection
  const safeDboyData = async (docSnap: any): Promise<DeliveryBoy> => {
    const data = docSnap.data() as DeliveryBoy;
    const dboyId = docSnap.id;

    // Fetch basket subcollection
    const basketQuery = query(
      collection(db, "deliveryBoys", dboyId, "basket")
    );
    const basketSnap = await getDocs(basketQuery);

    const basket: DeliveryBoy["basket"] = basketSnap.docs.map((b) => ({
      orderId: b.id,
      userId: b.data().userId || "N/A",
      name: b.data().name || "Unknown Order",
      address: b.data().address || "N/A",
      totalAmount: Number(b.data().totalAmount || 0),
      weight: Number(b.data().weight || 0),
    }));

    return {
      id: dboyId,
      name: data.name || "N/A",
      phone: data.phone || "N/A",
      status: data.status || "Inactive",
      basket: basket,
    };
  };

  // --- Core Data Fetching Logic ---
  const fetchData = async (view: DashboardView) => {
    if (loading) return;
    setLoading(true);
    try {
      if (view === "products") {
        const productsQuery = query(collection(db, "products"), orderBy("name"));
        const productsSnap = await getDocs(productsQuery);
        const productsData = productsSnap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Product),
        })) as Product[];

        setProducts(productsData);

        // Also fetch categories
        const categoriesQuery = query(collection(db, "categories"), orderBy("name"));
        const categoriesSnap = await getDocs(categoriesQuery);
        const categoriesData: Category[] = [];
        
        for (const docSnap of categoriesSnap.docs) {
          // Count products in this category
          const categoryProducts = productsData.filter(p => p.category === docSnap.id);
          
          categoriesData.push({
            id: docSnap.id,
            ...docSnap.data(),
            productCount: categoryProducts.length,
          } as Category);
        }
        
        setCategories(categoriesData);
      } else if (view === "categories") {
        const categoriesQuery = query(collection(db, "categories"), orderBy("name"));
        const categoriesSnap = await getDocs(categoriesQuery);
        const categoriesData: Category[] = [];
        
        // Get all products to count
        const productsQuery = query(collection(db, "products"));
        const productsSnap = await getDocs(productsQuery);
        const allProducts = productsSnap.docs.map(d => ({
          id: d.id,
          ...d.data()
        })) as Product[];
        
        for (const docSnap of categoriesSnap.docs) {
          const categoryProducts = allProducts.filter(p => p.category === docSnap.id);
          
          categoriesData.push({
            id: docSnap.id,
            ...docSnap.data(),
            productCount: categoryProducts.length,
          } as Category);
        }
        
        setCategories(categoriesData);
      } else if (view === "customers") {
        const snap = await getDocs(collection(db, "users"));
        setCustomers(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Customer),
          })) as Customer[]
        );
      } else if (view === "orders" || view === "earnings" || view === "dboyBasket") {
        // Fetch ALL orders from ALL users using collectionGroup
        const ordersSnap = await getDocs(collectionGroup(db, "orders"));

        let allOrders: Order[] = ordersSnap.docs.map((doc) =>
          safeData({
            ...doc.data(),
            id: doc.id,
            userId: doc.ref.parent.parent?.id, // gets correct userId
          })
        );

        // View Filters
        if (view === "orders") {
          // Show all non-finalized orders
          allOrders = allOrders.filter(
            (order) =>
              order.status !== "Delivered" && order.status !== "Cancelled"
          );
        }
        
        // 🔑 FIX: When viewing Earnings or Delivery Basket, DO NOT filter out Delivered/Cancelled orders initially.
        // We only filter for 'Ready to Dispatch' for the 'dboyBasket' grouping later.
        
        if (view === "dboyBasket") {
          // The grouping logic relies on orders marked "Ready to Dispatch" and unassigned.
          // We will use the full `allOrders` list for sorting, but only filter it *before* creating baskets.
        }

        // ==========================================================
        // 🔑 NEW LOGIC: Custom Order Sorting (Applies to all three views)
        // 1. Move "Out for Delivery" to the bottom.
        // 2. Otherwise, sort by date descending (newest on top).
        // ==========================================================
        allOrders.sort((a, b) => {
          // Convert orderDate strings to timestamps for robust comparison
          const dateA = new Date(a.orderDate).getTime();
          const dateB = new Date(b.orderDate).getTime();

          const isOutForDeliveryA = a.status === "Out for Delivery";
          const isOutForDeliveryB = b.status === "Out for Delivery";

          // Custom Rule: Move "Out for Delivery" to the end
          if (isOutForDeliveryA && !isOutForDeliveryB) {
            return 1; // A (Out for Delivery) goes after B
          }
          if (!isOutForDeliveryA && isOutForDeliveryB) {
            return -1; // A goes before B (B is Out for Delivery)
          }

          // Default Rule: Sort by date descending (newest on top)
          // Note: This also applies to orders within the "Out for Delivery" group.
          return dateB - dateA;
        });

        setOrders(allOrders);

        // Fetch Delivery Boys for all three views (Orders, Earnings, Basket)
        const dboySnap = await getDocs(collection(db, "deliveryBoys"));
        const boysWithBasket = await Promise.all(
          dboySnap.docs.map(safeDboyData)
        );
        setDeliveryBoys(boysWithBasket);

        if (view === "dboyBasket") {
          // Filter to only include orders ready for dispatch for basket creation
          const readyOrders = allOrders.filter(
            (order) =>
              order.status === "Ready to Dispatch" && !order.deliveryBoyId
          );
          // The grouping logic by areaCode is here
          const calculatedBaskets = createDeliveryBasket(readyOrders);
          setDeliveryBaskets(calculatedBaskets);
        }
      } else if (view === "delivery") {
        const snap = await getDocs(collection(db, "deliveryBoys"));
        const boysWithBasket = await Promise.all(
          snap.docs.map(safeDboyData)
        );
        setDeliveryBoys(boysWithBasket);
      }
    } catch (err) {
      console.error("fetchData error:", err);
      showNotification("Failed to fetch data. Check console.", "error");
    }

    setLoading(false);
  };

  // NEW: Auto-refresh logic for ORDER LIST ONLY
  const startOrderListAutoRefresh = () => {
    // Clear any existing interval
    if (orderRefreshIntervalId) {
      clearInterval(orderRefreshIntervalId);
      setOrderRefreshIntervalId(null);
    }
    
    // Only start auto-refresh when we're in the "orders" view AND auto-refresh is enabled
    if (orderListAutoRefresh && currentView === "orders") {
      console.log("Starting auto-refresh for order list...");
      const intervalId = setInterval(() => {
        console.log("Auto-refreshing order list...");
        fetchData("orders");
      }, 5000); // Refresh every 5 seconds
      
      setOrderRefreshIntervalId(intervalId);
    }
  };

  // NEW: Toggle auto-refresh for order list
  const toggleOrderListAutoRefresh = () => {
    const newState = !orderListAutoRefresh;
    setOrderListAutoRefresh(newState);
    
    if (newState) {
      showNotification("Order list auto-refresh enabled (5 seconds)", "info");
      // If we're already in orders view, start the refresh
      if (currentView === "orders") {
        startOrderListAutoRefresh();
      }
    } else {
      // Stop the interval if it's running
      if (orderRefreshIntervalId) {
        clearInterval(orderRefreshIntervalId);
        setOrderRefreshIntervalId(null);
      }
      showNotification("Order list auto-refresh disabled", "info");
    }
  };

  useEffect(() => {
    fetchData(currentView);
    
    // Start/stop auto-refresh based on current view
    if (currentView === "orders" && orderListAutoRefresh) {
      startOrderListAutoRefresh();
    } else {
      // Stop auto-refresh if we leave the orders view
      if (orderRefreshIntervalId) {
        clearInterval(orderRefreshIntervalId);
        setOrderRefreshIntervalId(null);
      }
    }
    
    // Cleanup interval on component unmount
    return () => {
      if (orderRefreshIntervalId) {
        clearInterval(orderRefreshIntervalId);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentView, orderListAutoRefresh]);

  // LOGOUT HANDLER
  const handleLogout = async () => {
    try {
      await signOut(auth);
      router.push("/");
    } catch (error) {
      console.error("Logout error:", error);
      showNotification("Failed to log out.", "error");
    }
  };

  // ====================================================================
  // ## 1. Category Management (📁) - FIXED IMAGE UPLOAD
  // ====================================================================
  const handleCategoryFormChange = (
    e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>
  ) => {
    const { name, value } = e.target;
    setCategoryForm(prev => ({
      ...prev,
      [name]: value
    }));
  };

  const handleSaveCategory = async () => {
    if (!categoryForm.name.trim()) {
      showNotification("Category name is required", "error");
      return;
    }

    setLoading(true);
    try {
      let imageUrl = categoryForm.imageUrl;
      
      // 🔥 FIX: Always upload new image if file is selected
      if (selectedCategoryImageFile) {
        showNotification("Uploading image to ImgBB...", "info");
        imageUrl = await handleImageUpload(selectedCategoryImageFile, "categories");
        showNotification("Image uploaded successfully!", "success");
      }
      // 🔥 FIX: If imageUrl is empty and no file selected, use fallback
      else if (!imageUrl.trim()) {
        imageUrl = FALLBACK_IMAGE_URL;
      }

      const payload = {
        ...categoryForm,
        imageUrl,
        updatedAt: new Date(),
      };

      if (editingCategory?.id) {
        // Update existing category
        await updateDoc(doc(db, "categories", editingCategory.id), payload);
        showNotification("Category updated successfully", "success");
      } else {
        // Create new category
        await addDoc(collection(db, "categories"), {
          ...payload,
          createdAt: new Date(),
        });
        showNotification("Category created successfully", "success");
      }

      // Reset form
      setCategoryForm({
        name: "",
        description: "",
        imageUrl: "",
        productCount: 0,
      });
      setEditingCategory(null);
      setSelectedCategoryImageFile(null);
      
      // Refresh data
      await fetchData("categories");
      
    } catch (err) {
      console.error("Error saving category:", err);
      showNotification("Failed to save category", "error");
    }
    setLoading(false);
  };

  // 🔥 NEW: Function to remove category image
  const handleRemoveCategoryImage = () => {
    setCategoryForm(prev => ({
      ...prev,
      imageUrl: ""
    }));
    setSelectedCategoryImageFile(null);
    if (categoryFileInputRef.current) {
      categoryFileInputRef.current.value = "";
    }
  };

  const handleDeleteCategory = async (id: string) => {
    if (!confirm("Delete this category? Products in this category will lose their category reference.")) return;
    
    setLoading(true);
    try {
      // Check if category has products
      const categoryProducts = products.filter(p => p.category === id);
      if (categoryProducts.length > 0) {
        if (!confirm(`This category has ${categoryProducts.length} product(s). Delete anyway?`)) {
          setLoading(false);
          return;
        }
      }
      
      await deleteDoc(doc(db, "categories", id));
      showNotification("Category deleted", "success");
      await fetchData("categories");
      if (selectedCategory === id) {
        setSelectedCategory(null);
        fetchData("products");
      }
    } catch (err) {
      console.error("Error deleting category:", err);
      showNotification("Failed to delete category", "error");
    }
    setLoading(false);
  };

  const handleEditCategory = (category: Category) => {
    setEditingCategory(category);
    setCategoryForm({
      name: category.name,
      description: category.description || "",
      imageUrl: category.imageUrl || "",
      productCount: category.productCount || 0,
    });
    setSelectedCategoryImageFile(null);
    setCurrentView("categories");
  };

  // ====================================================================
  // ## 2. Products Actions (🛍️) - FIXED IMAGE UPLOAD
  // ====================================================================
  const handleProductFormChange = (
    e: React.ChangeEvent<
      HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
    >
  ) => {
    const { name, value } = e.target;

    if (name === "weightUnit") {
      setProductForm((prev) => ({
        ...prev,
        weightUnit: value as "g" | "kg",
      }));
    } else if (name === "category") {
      setProductForm((prev) => ({
        ...prev,
        category: value,
      }));
    } else {
      setProductForm((prev) => ({
        ...prev,
        [name]:
          name === "price" || name === "originalPrice" || name === "quantity" || name === "weight"
            ? name === "price" || name === "originalPrice"
              ? parseFloat(value || "0")
              : parseInt(value || "0")
            : value,
      }));
    }
  };

  const handleSaveProduct = async () => {
    if (
      !productForm.name ||
      productForm.price <= 0 ||
      productForm.quantity < 0 ||
      productForm.weight <= 0
    ) {
      return showNotification("Fill product fields correctly", "error");
    }

    if (!productForm.category) {
      return showNotification("Please select a category", "error");
    }

    setLoading(true);
    try {
      let imageUrl = productForm.imageUrl;
      
      // 🔥 FIX: Always upload new image if file is selected
      if (selectedProductImageFile) {
        showNotification("Uploading image to ImgBB...", "info");
        imageUrl = await handleImageUpload(selectedProductImageFile, "products");
        showNotification("Image uploaded successfully!", "success");
      }
      // 🔥 FIX: If imageUrl is empty and no file selected, use fallback
      else if (!imageUrl.trim()) {
        imageUrl = FALLBACK_IMAGE_URL;
      }

      // Convert weight to grams for storage
      const weightInGrams =
        productForm.weightUnit === "kg"
          ? productForm.weight * 1000
          : productForm.weight;

      const payload = {
        name: productForm.name,
        description: productForm.description,
        imageUrl,
        price: productForm.price,
        originalPrice: productForm.originalPrice || productForm.price,
        quantity: productForm.quantity,
        weight: weightInGrams,
        category: productForm.category,
        updatedAt: new Date(),
      };

      if (editingProduct?.id) {
        await updateDoc(
          doc(db, "products", editingProduct.id),
          payload
        );
        showNotification("Product updated", "success");
      } else {
        await addDoc(collection(db, "products"), {
          ...payload,
          createdAt: new Date(),
        });
        showNotification("Product added", "success");
      }

      setEditingProduct(null);
      setSelectedProductImageFile(null);
      setProductForm({
        name: "",
        imageUrl: "",
        price: 0,
        originalPrice: 0,
        quantity: 0,
        weight: 1000,
        weightUnit: "g",
        description: "",
        category: selectedCategory || "",
      });
      await fetchData("products");
    } catch (err) {
      console.error("product save error:", err);
      showNotification("Error saving product", "error");
    }
    setLoading(false);
  };

  // 🔥 NEW: Function to remove product image
  const handleRemoveProductImage = () => {
    setProductForm(prev => ({
      ...prev,
      imageUrl: ""
    }));
    setSelectedProductImageFile(null);
    if (productFileInputRef.current) {
      productFileInputRef.current.value = "";
    }
  };

  const handleDeleteProduct = async (id: string) => {
    if (!confirm("Delete product?")) return;
    setLoading(true);
    try {
      await deleteDoc(doc(db, "products", id));
      showNotification("Product deleted", "success");
      await fetchData("products");
    } catch (err) {
      console.error(err);
      showNotification("Error deleting product", "error");
    }
    setLoading(false);
  };

  const handleEditClick = (p: Product) => {
    setEditingProduct(p);
    // Convert weight back to appropriate unit for display
    const displayWeight = p.weight >= 1000 ? p.weight / 1000 : p.weight;
    const displayWeightUnit = p.weight >= 1000 ? "kg" : "g";

    setProductForm({
      ...p,
      weight: displayWeight,
      weightUnit: displayWeightUnit as "g" | "kg",
      imageUrl: p.imageUrl // Keep the existing image URL
    });
    setSelectedProductImageFile(null); // Clear any previous file selection
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  // ====================================================================
  // ## 3. Order Actions (📦)
  // ====================================================================

  // Manual Status Update Function
  const handleManualStatusUpdate = async (
    order: Order,
    newStatus: OrderStatus
  ) => {
    if (!order.id || !order.userId) return;

    setLoading(true);
    try {
      const userOrderRef = doc(db, "users", order.userId, "orders", order.id);

      // A. Handle Status Change (including Delivered/Cancelled/Assigned)
      if (newStatus === "Delivered" || newStatus === "Cancelled") {
        // Handle Delivered/Cancelled - remove from basket and clear assignment
        if (order.deliveryBoyId) {
          // 1. Remove from Delivery Boy's basket subcollection
          await deleteDoc(
            doc(db, "deliveryBoys", order.deliveryBoyId, "basket", order.id)
          );

          // 2. Check if the basket is now empty and update Dboy status
          const basketSnap = await getDocs(
            collection(db, "deliveryBoys", order.deliveryBoyId, "basket")
          );
          if (basketSnap.empty) {
            await updateDoc(doc(db, "deliveryBoys", order.deliveryBoyId), {
              status: "Active",
            });
          }
        }

        // 3. Update the Order status and clear Dboy assignment in user's subcollection
        await updateDoc(userOrderRef, {
          status: newStatus,
          deliveryBoyId: null,
          deliveryBoyName: null,
        });
      } else {
        // Normal status update (Pending, Processing, Ready to Dispatch, Out for Delivery)
        await updateDoc(userOrderRef, { status: newStatus });
      }

      showNotification(`Order updated to ${newStatus}`, "success");
      
      // After updating, check if we need to switch view or refetch
      if (
        (newStatus === "Delivered" || newStatus === "Cancelled") &&
        currentView === "orders"
      ) {
        // If an order is finalized and we are in the 'orders' view, refresh to remove it
        await fetchData("orders");
      } else if (currentView === "earnings") {
         // If we are in 'earnings', refresh to update revenue metrics
        await fetchData("earnings");
      } else {
        // For other statuses/views, a quick update of the list is needed
        await fetchData(currentView);
      }
      
    } catch (err) {
      console.error("Manual status update error:", err);
      showNotification("Error updating order status", "error");
    }

    setLoading(false);
  };

  // ====================================================================
  // ## 4. Delivery Basket Logic (🧺)
  // ====================================================================
  const createDeliveryBasket = (allOrders: Order[]): DeliveryBasket[] => {
    // Only include orders with status "Ready to Dispatch" and no delivery boy assigned
    const readyToDispatchOrders = allOrders.filter(
      (order) => order.status === "Ready to Dispatch" && !order.deliveryBoyId
    );

    if (readyToDispatchOrders.length === 0) {
      return [];
    }

    // Group orders by area code
    const ordersByAreaCode = readyToDispatchOrders.reduce(
      (acc, order) => {
        const areaCode =
          order.areaCode || getAreaCode(order.deliveryAddress, undefined);
        if (!acc[areaCode]) {
          acc[areaCode] = [];
        }
        acc[areaCode].push(order);
        return acc;
      },
      {} as Record<string, Order[]>
    );

    const baskets: DeliveryBasket[] = [];
    let basketCounter = 1;

    // Create baskets for each area code
    for (const areaCode in ordersByAreaCode) {
      let areaOrders = ordersByAreaCode[areaCode];

      // Sort orders by weight (descending) for better packing
      areaOrders.sort((a, b) => b.totalWeight - a.totalWeight);

      let currentBasket: Order[] = [];
      let currentTotalItems = 0;
      let currentTotalWeight = 0; // in grams
      const MAX_WEIGHT = 10000; // 10kg in grams

      for (const order of areaOrders) {
        const orderItemCount = order.items.reduce(
          (sum, item) => sum + (item.quantity || 0),
          0
        );

        // Check if order weight exceeds 10kg (10000g) - put in separate basket
        if (order.totalWeight > MAX_WEIGHT) {
          // Finalize current basket if it has orders
          if (currentBasket.length > 0) {
            baskets.push({
              areaCode,
              basketId: `BASKET-${basketCounter++}`,
              totalItems: currentTotalItems,
              totalWeight: currentTotalWeight,
              orders: currentBasket,
            });
            currentBasket = [];
            currentTotalItems = 0;
            currentTotalWeight = 0;
          }

          // Create separate basket for this heavy order
          baskets.push({
            areaCode,
            basketId: `BASKET-${basketCounter++}`,
            totalItems: orderItemCount,
            totalWeight: order.totalWeight,
            orders: [order],
          });
          continue;
        }

        // Check if adding this order would exceed weight limit
        if (currentTotalWeight + order.totalWeight > MAX_WEIGHT) {
          // Finalize current basket
          if (currentBasket.length > 0) {
            baskets.push({
              areaCode,
              basketId: `BASKET-${basketCounter++}`,
              totalItems: currentTotalItems,
              totalWeight: currentTotalWeight,
              orders: currentBasket,
            });
          }

          // Start new basket with this order
          currentBasket = [order];
          currentTotalItems = orderItemCount;
          currentTotalWeight = order.totalWeight;
        } else {
          // Add order to current basket
          currentBasket.push(order);
          currentTotalItems += orderItemCount;
          currentTotalWeight += order.totalWeight;
        }
      }

      // Add remaining orders in current basket
      if (currentBasket.length > 0) {
        baskets.push({
          areaCode,
          basketId: `BASKET-${basketCounter++}`,
          totalItems: currentTotalItems,
          totalWeight: currentTotalWeight,
          orders: currentBasket,
        });
      }
    }

    // Fallback block (to ensure all readyToDispatchOrders are processed, though redundant if loop works)
    if (baskets.length === 0 && readyToDispatchOrders.length > 0) {
      for (const order of readyToDispatchOrders) {
        const orderItemCount = order.items.reduce(
          (sum, item) => sum + (item.quantity || 0),
          0
        );
        baskets.push({
          areaCode: order.areaCode || getAreaCode(order.deliveryAddress, undefined),
          basketId: `BASKET-${basketCounter++}`,
          totalItems: orderItemCount,
          totalWeight: order.totalWeight,
          orders: [order],
        });
      }
    }

    return baskets;
  };

  // Handler to assign a whole calculated basket to a Delivery Boy
  const handleAssignBasket = async (
    basket: DeliveryBasket,
    dboyId: string,
    dboyName: string
  ) => {
    if (loading || basket.orders.length === 0 || !dboyId) return;
    setLoading(true);

    let successCount = 0;
    let errorOccurred = false;

    try {
      const dboyRef = doc(db, "deliveryBoys", dboyId);

      // 1. Process each order in the basket
      for (const order of basket.orders) {
        if (!order.id || !order.userId) continue;

        // Update order in user's subcollection
        const userOrderRef = doc(db, "users", order.userId, "orders", order.id);

        // a. Prepare Simplified Order Payload for the Delivery Boy's Basket subcollection
        const simplePayload = {
          userId: order.userId,
          name: order.name,
          address: order.deliveryAddress,
          totalAmount: order.totalAmount,
          weight: order.totalWeight,
        };

        // b. Add order to the Delivery Boy's basket subcollection
        await setDoc(
          doc(db, "deliveryBoys", dboyId, "basket", order.id),
          simplePayload
        );

        // c. Update the main order document in user's subcollection
        const updatePayload = {
          status: "Assigned", // Change status to "Assigned" when assigned
          deliveryBoyId: dboyId,
          deliveryBoyName: dboyName,
        };
        await updateDoc(userOrderRef, updatePayload);

        successCount++;
      }

      // 2. Update the Delivery Boy's status to 'On Delivery'
      await updateDoc(dboyRef, {
        status: "On Delivery",
      });

      showNotification(
        `Basket ${basket.basketId} (${successCount} orders, ${formatWeight(
          basket.totalWeight
        )}) assigned to ${dboyName}.`,
        "success"
      );
      await fetchData("dboyBasket");
    } catch (err) {
      console.error("Assign Basket error:", err);
      showNotification("Error assigning basket.", "error");
      errorOccurred = true;
    }

    if (!errorOccurred && successCount === 0) {
      showNotification(
        "No orders were successfully assigned in the basket.",
        "error"
      );
    }
    setLoading(false);
  };

  // NEW FUNCTION: Handle basket delivery boy selection
  const handleBasketDeliveryBoyChange = (
    basketId: string,
    dboyId: string,
    dboyName: string
  ) => {
    setSelectedBasketDeliveryBoy((prev) => ({
      ...prev,
      [basketId]: { id: dboyId, name: dboyName },
    }));
  };

  // NEW FUNCTION: Dispatch selected basket
  const handleDispatchBasket = (basket: DeliveryBasket) => {
    const selectedDboy = selectedBasketDeliveryBoy[basket.basketId];
    if (!selectedDboy) {
      showNotification("Please select a delivery boy for this basket", "error");
      return;
    }

    handleAssignBasket(basket, selectedDboy.id, selectedDboy.name);
  };

  // ====================================================================
  // ## 5. Delivery Boys Actions (🛵)
  // ====================================================================
  const handleAddDeliveryBoy = async () => {
    if (!newDboyName || !newDboyPhone)
      return showNotification("Enter name & phone", "error");
    setLoading(true);
    try {
      await addDoc(collection(db, "deliveryBoys"), {
        name: newDboyName,
        phone: newDboyPhone,
        status: "Active" as DeliveryBoy["status"],
        createdAt: new Date(),
      });
      showNotification("Delivery Boy added", "success");
      setNewDboyName("");
      setNewDboyPhone("");
      await fetchData("delivery");
    } catch (err) {
      console.error(err);
      showNotification("Error adding delivery boy", "error");
    }
    setLoading(false);
  };

  const handleDeleteDeliveryBoy = async (id: string) => {
    if (!confirm("Remove delivery boy?")) return;
    setLoading(true);
    try {
      await deleteDoc(doc(db, "deliveryBoys", id));
      showNotification("Delivery Boy removed", "success");
      await fetchData("delivery");
    } catch (err) {
      console.error(err);
      showNotification("Error removing delivery boy", "error");
    }
    setLoading(false);
  };

  const handleUpdateDboy = async () => {
    if (
      !editingDboy ||
      !editingDboy.id ||
      !editingDboy.name ||
      !editingDboy.phone
    ) {
      return showNotification("Invalid data for update.", "error");
    }

    setLoading(true);
    try {
      const dboyRef = doc(db, "deliveryBoys", editingDboy.id);
      await updateDoc(dboyRef, {
        name: editingDboy.name,
        phone: editingDboy.phone,
        status: editingDboy.status,
      });

      showNotification(
        `Delivery Boy ${editingDboy.name} updated.`,
        "success"
      );
      setEditingDboy(null);
      await fetchData("delivery");
    } catch (err) {
      console.error("update dboy error:", err);
      showNotification("Error updating Delivery Boy.", "error");
    }
    setLoading(false);
  };

  // ====================================================================
  // ## 6. Earnings Calculations (📊)
  // ====================================================================
  const { totalRevenue, ordersCompleted, averageOrderValue, deliveredOrders } = useMemo(() => {
    let revenue = 0;
    let completed = 0;
    const deliveredOrders: Order[] = [];

    orders.forEach((o) => {
      const amount = Number(o.totalAmount || 0);
      if (o.status === "Delivered" && amount > 0) {
        revenue += amount;
        completed++;
        deliveredOrders.push(o);
      }
    });

    // Sort delivered orders by date descending (newest delivered first)
    deliveredOrders.sort((a, b) => {
      const dateA = new Date(a.orderDate).getTime();
      const dateB = new Date(b.orderDate).getTime();
      return dateB - dateA;
    });

    return {
      totalRevenue: revenue,
      ordersCompleted: completed,
      averageOrderValue: completed > 0 ? revenue / completed : 0,
      deliveredOrders,
    };
  }, [orders]);

  // ====================================================================
  // ## Rendering Functions - FIXED IMAGE UPLOAD
  // ====================================================================

  // --- 1. Products Render (🛍️) - FIXED
  const renderProducts = () => (
    <div className="bg-white p-6 rounded-lg shadow-md">
      <div className="flex justify-between items-center mb-6">
        <h2 className="text-2xl font-semibold text-gray-800">
          🛍️ Product Management ({products.length} Total)
        </h2>
        <button
          onClick={() => setCurrentView("categories")}
          className="px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700"
        >
          Manage Categories
        </button>
      </div>

      {/* Category Filter */}
      <div className="mb-4 p-3 bg-gray-50 rounded-lg">
        <div className="flex items-center space-x-2">
          <span className="text-sm font-medium text-gray-700">Filter by Category:</span>
          <select
            value={selectedCategory || ""}
            onChange={(e) => {
              setSelectedCategory(e.target.value || null);
              if (e.target.value) {
                // Filter products by category
                const filteredProducts = products.filter(p => p.category === e.target.value);
                setProducts(filteredProducts);
              } else {
                fetchData("products");
              }
            }}
            className="p-2 border rounded-md"
          >
            <option value="">All Categories</option>
            {categories.map((cat) => (
              <option key={cat.id} value={cat.id}>
                {cat.name} ({cat.productCount})
              </option>
            ))}
          </select>
          {selectedCategory && (
            <button
              onClick={() => {
                setSelectedCategory(null);
                fetchData("products");
              }}
              className="px-3 py-2 bg-gray-200 text-gray-700 rounded-md hover:bg-gray-300 text-sm"
            >
              Clear Filter
            </button>
          )}
        </div>
      </div>

      {/* Product Form */}
      <div className="mb-8 p-4 border rounded-lg bg-gray-50">
        <h3 className="text-xl font-semibold mb-4">
          {editingProduct ? `Edit Product: ${productForm.name}` : "Add New Product"}
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          <input
            name="name"
            value={productForm.name}
            onChange={handleProductFormChange}
            placeholder="Product Name *"
            className="p-2 border rounded-md"
          />

          {/* Category Selection */}
          <select
            name="category"
            value={productForm.category}
            onChange={handleProductFormChange}
            className="p-2 border rounded-md"
          >
            <option value="">Select Category *</option>
            {categories.map((cat) => (
              <option key={cat.id} value={cat.id}>
                {cat.name}
              </option>
            ))}
          </select>

          {/* 🔥 FIXED: Product Image Upload with ImgBB */}
          <div className="col-span-1 md:col-span-2 lg:col-span-3">
            <div className="space-y-4">
              {/* Current Image Preview */}
              {productForm.imageUrl && !selectedProductImageFile && (
                <div className="space-y-2">
                  <label className="block text-sm font-medium text-gray-700">
                    Current Image
                  </label>
                  <div className="flex items-center space-x-4">
                    <div className="w-20 h-20 border rounded overflow-hidden">
                      <Image
                        src={productForm.imageUrl || FALLBACK_IMAGE_URL}
                        alt="Current product"
                        width={80}
                        height={80}
                        className="w-full h-full object-cover"
                        onError={(e) => {
                          (e.target as HTMLImageElement).src = FALLBACK_IMAGE_URL;
                        }}
                      />
                    </div>
                    <button
                      type="button"
                      onClick={handleRemoveProductImage}
                      className="px-3 py-1 bg-red-100 text-red-700 hover:bg-red-200 rounded-md text-sm"
                    >
                      Remove Image
                    </button>
                  </div>
                </div>
              )}

              {/* Option 1: File Upload (uses ImgBB) */}
              <div className="space-y-2">
                <label className="block text-sm font-medium text-gray-700">
                  {editingProduct ? "Upload New Image" : "Upload Product Image"} (Uses ImgBB)
                </label>
                <div className="flex items-center space-x-4">
                  <input
                    type="file"
                    accept="image/*"
                    onChange={(e) => setSelectedProductImageFile(e.target.files?.[0] || null)}
                    className="p-2 border rounded-md flex-1"
                    ref={productFileInputRef}
                  />
                  <button
                    type="button"
                    onClick={() => productFileInputRef.current?.click()}
                    className="px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700"
                  >
                    Browse
                  </button>
                </div>
              </div>

              {/* Option 2: Direct URL Input */}
              <div className="space-y-2">
                <label className="block text-sm font-medium text-gray-700">
                  Or Enter Image URL
                </label>
                <div className="flex space-x-2">
                  <input
                    type="url"
                    name="imageUrl"
                    value={productForm.imageUrl}
                    onChange={handleProductFormChange}
                    placeholder="https://example.com/image.jpg"
                    className="p-2 border rounded-md flex-1"
                  />
                  {productForm.imageUrl && (
                    <button
                      type="button"
                      onClick={() => window.open(productForm.imageUrl, '_blank')}
                      className="px-3 py-2 bg-gray-100 hover:bg-gray-200 rounded-md text-sm"
                      title="Open image in new tab"
                    >
                      🔗
                    </button>
                  )}
                </div>
              </div>

              {/* Quick Image URLs */}
              <div className="space-y-2">
                <label className="block text-sm font-medium text-gray-700">
                  Quick Image Suggestions:
                </label>
                <div className="flex flex-wrap gap-2">
                  {QUICK_IMAGE_URLS.map((img, index) => (
                    <button
                      key={index}
                      type="button"
                      onClick={() => {
                        setProductForm(prev => ({
                          ...prev,
                          imageUrl: img.url
                        }));
                        setSelectedProductImageFile(null); // Clear file selection when using URL
                      }}
                      className="px-3 py-1 text-xs bg-gray-100 hover:bg-gray-200 rounded-md"
                    >
                      {img.name}
                    </button>
                  ))}
                </div>
              </div>

              {/* New Image Preview */}
              {selectedProductImageFile && (
                <div className="mt-2">
                  <p className="text-sm text-gray-600 mb-1">New Image Preview:</p>
                  <div className="w-32 h-32 mt-1 border rounded overflow-hidden">
                    <Image
                      src={URL.createObjectURL(selectedProductImageFile)}
                      alt="Preview"
                      width={128}
                      height={128}
                      className="w-full h-full object-cover"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>

          <input
            name="price"
            type="number"
            step="0.01"
            value={productForm.price || ""}
            onChange={handleProductFormChange}
            placeholder="Current Price (₹) *"
            className="p-2 border rounded-md"
          />

          <input
            name="originalPrice"
            type="number"
            step="0.01"
            value={productForm.originalPrice || ""}
            onChange={handleProductFormChange}
            placeholder="Original Price (₹)"
            className="p-2 border rounded-md"
          />

          <input
            name="quantity"
            type="number"
            value={productForm.quantity || ""}
            onChange={handleProductFormChange}
            placeholder="Stock Quantity"
            className="p-2 border rounded-md"
          />

          {/* Weight Input Group */}
          <div className="flex space-x-2">
            <input
              name="weight"
              type="number"
              step="0.01"
              value={productForm.weight || ""}
              onChange={handleProductFormChange}
              placeholder="Weight"
              className="p-2 border rounded-md w-2/3"
            />
            <select
              name="weightUnit"
              value={productForm.weightUnit}
              onChange={handleProductFormChange}
              className="p-2 border rounded-md w-1/3"
            >
              <option value="g">g</option>
              <option value="kg">kg</option>
            </select>
          </div>

          <textarea
            name="description"
            value={productForm.description}
            onChange={handleProductFormChange}
            placeholder="Product Description"
            className="p-2 border rounded-md md:col-span-2 lg:col-span-3"
            rows={3}
          />
        </div>
        <div className="mt-4 flex space-x-2">
          <button
            onClick={handleSaveProduct}
            disabled={loading}
            className={`px-4 py-2 text-white rounded-md transition duration-150 ${
              loading
                ? "bg-gray-400 cursor-not-allowed"
                : "bg-green-600 hover:bg-green-700"
            }`}
          >
            {loading
              ? "Saving..."
              : editingProduct
              ? "Update Product"
              : "Add Product"}
          </button>
          {editingProduct && (
            <button
              onClick={() => {
                setEditingProduct(null);
                setProductForm({
                  name: "",
                  imageUrl: "",
                  price: 0,
                  originalPrice: 0,
                  quantity: 0,
                  weight: 1000,
                  weightUnit: "g",
                  description: "",
                  category: selectedCategory || "",
                });
                setSelectedProductImageFile(null);
              }}
              className="px-4 py-2 bg-gray-500 text-white rounded-md hover:bg-gray-600"
            >
              Cancel Edit
            </button>
          )}
        </div>
      </div>

      {/* Product List */}
      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-gray-200">
          <thead className="bg-gray-50">
            <tr>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Image
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Name
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Category
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Price (₹)
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Weight
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Stock
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Actions
              </th>
            </tr>
          </thead>
          <tbody className="bg-white divide-y divide-gray-200">
            {products.map((p) => {
              const category = categories.find(c => c.id === p.category);
              return (
                <tr key={p.id}>
                  <td className="px-6 py-4 whitespace-nowrap">
                    <div className="w-10 h-10">
                      <Image
                        src={p.imageUrl || FALLBACK_IMAGE_URL}
                        alt={p.name}
                        width={40}
                        height={40}
                        className="rounded object-cover"
                        onError={(e) => {
                          (e.target as HTMLImageElement).src = FALLBACK_IMAGE_URL;
                        }}
                      />
                    </div>
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-sm font-medium text-gray-900">
                    <div>
                      <p className="font-medium">{p.name}</p>
                      <p className="text-xs text-gray-600 truncate max-w-xs">
                        {p.description}
                      </p>
                    </div>
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                    <span className="px-2 py-1 bg-blue-100 text-blue-800 text-xs rounded">
                      {category?.name || "Uncategorized"}
                    </span>
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                    <div>
                      <p className="font-semibold">{formatCurrency(p.price)}</p>
                      {p.originalPrice > p.price && (
                        <p className="text-xs text-gray-500 line-through">
                          {formatCurrency(p.originalPrice)}
                        </p>
                      )}
                    </div>
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                    {/* Since weight is stored in grams, we display it using the helper */}
                    {formatWeight(p.weight)}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                    <span className={`px-2 py-1 text-xs rounded ${
                      p.quantity > 10 
                        ? "bg-green-100 text-green-800"
                        : p.quantity > 0
                        ? "bg-yellow-100 text-yellow-800"
                        : "bg-red-100 text-red-800"
                    }`}>
                      {p.quantity}
                    </span>
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-sm font-medium">
                    <button
                      onClick={() => handleEditClick(p)}
                      className="text-indigo-600 hover:text-indigo-900 mr-3"
                    >
                      Edit
                    </button>
                    <button
                      onClick={() => p.id && handleDeleteProduct(p.id)}
                      className="text-red-600 hover:text-red-900"
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );

  // --- 2. Categories Render (📁) - FIXED
  const renderCategories = () => (
    <div className="bg-white p-6 rounded-lg shadow-md">
      <div className="flex justify-between items-center mb-6">
        <h2 className="text-2xl font-semibold text-gray-800">
          📁 Category Management ({categories.length} Total)
        </h2>
        <button
          onClick={() => setCurrentView("products")}
          className="px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700"
        >
          View Products
        </button>
      </div>

      {/* Category Form */}
      <div className="mb-8 p-4 border rounded-lg bg-gray-50">
        <h3 className="text-xl font-semibold mb-4">
          {editingCategory ? `Edit Category: ${categoryForm.name}` : "Add New Category"}
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <input
            name="name"
            value={categoryForm.name}
            onChange={handleCategoryFormChange}
            placeholder="Category Name *"
            className="p-2 border rounded-md"
          />

          {/* 🔥 FIXED: Category Image Upload with ImgBB */}
          <div className="col-span-1 md:col-span-2">
            <div className="space-y-4">
              {/* Current Image Preview */}
              {categoryForm.imageUrl && !selectedCategoryImageFile && (
                <div className="space-y-2">
                  <label className="block text-sm font-medium text-gray-700">
                    Current Image
                  </label>
                  <div className="flex items-center space-x-4">
                    <div className="w-20 h-20 border rounded overflow-hidden">
                      <Image
                        src={categoryForm.imageUrl || FALLBACK_IMAGE_URL}
                        alt="Current category"
                        width={80}
                        height={80}
                        className="w-full h-full object-cover"
                        onError={(e) => {
                          (e.target as HTMLImageElement).src = FALLBACK_IMAGE_URL;
                        }}
                      />
                    </div>
                    <button
                      type="button"
                      onClick={handleRemoveCategoryImage}
                      className="px-3 py-1 bg-red-100 text-red-700 hover:bg-red-200 rounded-md text-sm"
                    >
                      Remove Image
                    </button>
                  </div>
                </div>
              )}

              {/* Option 1: File Upload (uses ImgBB) */}
              <div className="space-y-2">
                <label className="block text-sm font-medium text-gray-700">
                  {editingCategory ? "Upload New Image" : "Upload Category Image"} (Uses ImgBB)
                </label>
                <div className="flex items-center space-x-4">
                  <input
                    type="file"
                    accept="image/*"
                    onChange={(e) => setSelectedCategoryImageFile(e.target.files?.[0] || null)}
                    className="p-2 border rounded-md flex-1"
                    ref={categoryFileInputRef}
                  />
                  <button
                    type="button"
                    onClick={() => categoryFileInputRef.current?.click()}
                    className="px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700"
                  >
                    Browse
                  </button>
                </div>
              </div>

              {/* Option 2: Direct URL Input */}
              <div className="space-y-2">
                <label className="block text-sm font-medium text-gray-700">
                  Or Enter Image URL
                </label>
                <div className="flex space-x-2">
                  <input
                    type="url"
                    name="imageUrl"
                    value={categoryForm.imageUrl}
                    onChange={handleCategoryFormChange}
                    placeholder="https://example.com/category-image.jpg"
                    className="p-2 border rounded-md flex-1"
                  />
                  {categoryForm.imageUrl && (
                    <button
                      type="button"
                      onClick={() => window.open(categoryForm.imageUrl, '_blank')}
                      className="px-3 py-2 bg-gray-100 hover:bg-gray-200 rounded-md text-sm"
                      title="Open image in new tab"
                    >
                      🔗
                    </button>
                  )}
                </div>
              </div>

              {/* Quick Image URLs */}
              <div className="space-y-2">
                <label className="block text-sm font-medium text-gray-700">
                  Quick Image Suggestions:
                </label>
                <div className="flex flex-wrap gap-2">
                  {QUICK_IMAGE_URLS.map((img, index) => (
                    <button
                      key={index}
                      type="button"
                      onClick={() => {
                        setCategoryForm(prev => ({
                          ...prev,
                          imageUrl: img.url
                        }));
                        setSelectedCategoryImageFile(null); // Clear file selection when using URL
                      }}
                      className="px-3 py-1 text-xs bg-gray-100 hover:bg-gray-200 rounded-md"
                    >
                      {img.name}
                    </button>
                  ))}
                </div>
              </div>

              {/* New Image Preview */}
              {selectedCategoryImageFile && (
                <div className="mt-2">
                  <p className="text-sm text-gray-600 mb-1">New Image Preview:</p>
                  <div className="w-32 h-32 mt-1 border rounded overflow-hidden">
                    <Image
                      src={URL.createObjectURL(selectedCategoryImageFile)}
                      alt="Preview"
                      width={128}
                      height={128}
                      className="w-full h-full object-cover"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>

          <textarea
            name="description"
            value={categoryForm.description}
            onChange={handleCategoryFormChange}
            placeholder="Category Description"
            className="p-2 border rounded-md md:col-span-2"
            rows={3}
          />
        </div>
        <div className="mt-4 flex space-x-2">
          <button
            onClick={handleSaveCategory}
            disabled={loading}
            className={`px-4 py-2 text-white rounded-md ${
              loading ? "bg-gray-400" : "bg-green-600 hover:bg-green-700"
            }`}
          >
            {loading ? "Saving..." : editingCategory ? "Update Category" : "Add Category"}
          </button>
          {editingCategory && (
            <button
              onClick={() => {
                setEditingCategory(null);
                setCategoryForm({
                  name: "",
                  description: "",
                  imageUrl: "",
                  productCount: 0,
                });
                setSelectedCategoryImageFile(null);
              }}
              className="px-4 py-2 bg-gray-500 text-white rounded-md hover:bg-gray-600"
            >
              Cancel
            </button>
          )}
        </div>
      </div>

      {/* Categories List */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {categories.length === 0 ? (
          <p className="text-gray-500">No categories yet. Create your first category!</p>
        ) : (
          categories.map((category) => (
            <div
              key={category.id}
              className={`border rounded-lg p-4 cursor-pointer transition-all ${
                selectedCategory === category.id
                  ? "border-blue-500 bg-blue-50"
                  : "hover:shadow-md"
              }`}
              onClick={() => {
                setSelectedCategory(category.id);
                setCurrentView("products");
              }}
            >
              <div className="flex items-center space-x-3 mb-3">
                {category.imageUrl && (
                  <div className="w-12 h-12">
                    <Image
                      src={category.imageUrl}
                      alt={category.name}
                      width={48}
                      height={48}
                      className="rounded object-cover"
                      onError={(e) => {
                        (e.target as HTMLImageElement).src = FALLBACK_IMAGE_URL;
                      }}
                    />
                  </div>
                )}
                <div>
                  <h3 className="font-semibold text-lg">{category.name}</h3>
                  <p className="text-sm text-gray-600">{category.productCount} products</p>
                </div>
              </div>
              {category.description && (
                <p className="text-sm text-gray-700 mb-3">{category.description}</p>
              )}
              <div className="flex justify-end space-x-2">
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    handleEditCategory(category);
                  }}
                  className="text-sm text-blue-600 hover:text-blue-800"
                >
                  Edit
                </button>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    handleDeleteCategory(category.id!);
                  }}
                  className="text-sm text-red-600 hover:text-red-800"
                >
                  Delete
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );

  // --- 3. Orders Render (📦) - UPDATED with auto-refresh for ORDER LIST ONLY
  const renderOrders = () => (
    <div className="bg-white p-6 rounded-lg shadow-md">
      <div className="flex justify-between items-center mb-6">
        <h2 className="text-2xl font-semibold text-gray-800">
          📦 Order Management ({orders.length} Active Orders)
        </h2>
        <div className="flex items-center space-x-2">
          {/* Auto-refresh toggle button - ONLY FOR ORDER LIST */}
          <button
            onClick={toggleOrderListAutoRefresh}
            className={`px-3 py-2 rounded-md text-sm font-medium transition-colors ${
              orderListAutoRefresh
                ? "bg-green-100 text-green-800 hover:bg-green-200"
                : "bg-gray-100 text-gray-800 hover:bg-gray-200"
            }`}
            title={orderListAutoRefresh ? "Auto-refresh enabled (5s)" : "Auto-refresh disabled"}
          >
            {orderListAutoRefresh ? "🔄 Auto-refresh ON" : "⏸️ Auto-refresh OFF"}
          </button>
          {orderListAutoRefresh && (
            <span className="text-xs text-gray-500 animate-pulse">
              Auto-refreshing every 5s
            </span>
          )}
        </div>
      </div>
      <p className="text-sm text-gray-600 mb-4">
        Orders are sorted by **Newest Date on top**, with **Out for Delivery**
        orders at the bottom. Only non-finalized orders are shown here.
        {orderListAutoRefresh && " (Auto-refresh every 5 seconds)"}
      </p>

      {/* Order List */}
      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-gray-200">
          <thead className="bg-gray-50">
            <tr>
              <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                ID/Date
              </th>
              <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Customer/Address
              </th>
              <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Details
              </th>
              <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Total (₹/W)
              </th>
              <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Delivery Boy
              </th>
              <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Status
              </th>
              <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Action
              </th>
            </tr>
          </thead>
          <tbody className="bg-white divide-y divide-gray-200">
            {orders.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-4 text-center text-gray-500">
                  No active orders found.
                </td>
              </tr>
            ) : (
              orders.map((o) => (
                <tr key={o.id}>
                  <td className="px-4 py-4 text-sm text-gray-900 max-w-xs truncate">
                    <span className="font-semibold block">{o.id?.substring(0, 8)}...</span>
                    <span className="text-xs text-gray-500">{o.orderDate}</span>
                  </td>
                  <td className="px-4 py-4 text-sm text-gray-500 max-w-xs">
                    <span className="font-medium block">{o.name}</span>
                    <span className="text-xs text-gray-600 block">
                      {o.phone}
                    </span>
                    <span className="text-xs text-gray-500 truncate block">
                      {o.deliveryAddress}
                    </span>
                    {o.areaCode && (
                      <span className="text-xs mt-1 inline-block bg-pink-100 text-pink-700 px-2 py-0.5 rounded-full">
                        {o.areaCode}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-4 text-xs text-gray-500 max-w-[150px]">
                    {o.items.map((item) => (
                      <div key={item.id} className="truncate">
                        {item.quantity} x {item.name}
                      </div>
                    ))}
                  </td>
                  <td className="px-4 py-4 text-sm text-gray-900">
                    <span className="font-semibold block">
                      {formatCurrency(o.totalAmount)}
                    </span>
                    <span className="text-xs text-gray-500">
                      {formatWeight(o.totalWeight)}
                    </span>
                  </td>
                  <td className="px-4 py-4 text-sm text-gray-500">
                    {o.deliveryBoyName || "Unassigned"}
                  </td>
                  <td className="px-4 py-4 whitespace-nowrap">
                    <span
                      className={`px-2 inline-flex text-xs leading-5 font-semibold rounded-full ${getStatusColor(
                        o.status
                      )}`}
                    >
                      {o.status}
                    </span>
                  </td>
                  <td className="px-4 py-4 text-sm font-medium space-y-1">
                    <select
                      value={o.status}
                      onChange={(e) =>
                        handleManualStatusUpdate(
                          o,
                          e.target.value as OrderStatus
                        )
                      }
                      className="mt-1 block w-full pl-3 pr-10 py-1 text-base border-gray-300 focus:outline-none focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm rounded-md"
                    >
                      <option value="Pending">Pending</option>
                      <option value="Processing">Processing</option>
                      <option value="Ready to Dispatch">
                        Ready to Dispatch
                      </option>
                      <option value="Out for Delivery">Out for Delivery</option>
                      <option value="Assigned">Assigned</option>
                      <option disabled>--- Final ---</option>
                      <option value="Delivered">Delivered</option>
                      <option value="Cancelled">Cancelled</option>
                    </select>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );

  // --- 4. Customers Render (👥)
  const renderCustomers = () => (
    <div className="bg-white p-6 rounded-lg shadow-md">
      <h2 className="text-2xl font-semibold mb-6 text-gray-800">
        👥 Customer List ({customers.length} Total)
      </h2>

      {/* Customer List */}
      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-gray-200">
          <thead className="bg-gray-50">
            <tr>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                ID
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Name/Email
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Contact
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Address
              </th>
            </tr>
          </thead>
          <tbody className="bg-white divide-y divide-gray-200">
            {customers.map((c) => (
              <tr key={c.id}>
                <td className="px-6 py-4 whitespace-nowrap text-sm font-medium text-gray-900 max-w-xs truncate">
                  {c.id}
                </td>
                <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                  <span className="font-medium block">{c.name}</span>
                  <span className="text-xs text-gray-600 block">{c.email}</span>
                </td>
                <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                  {c.phone}
                </td>
                <td className="px-6 py-4 text-sm text-gray-500 max-w-sm truncate">
                  {c.address}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );

  // --- 5. Delivery Boys Render (🛵)
  const renderDelivery = () => (
    <div className="bg-white p-6 rounded-lg shadow-md">
      <h2 className="text-2xl font-semibold mb-6 text-gray-800">
        🛵 Delivery Boy Management ({deliveryBoys.length} Total)
      </h2>

      <div className="mb-8 p-4 border rounded-lg bg-gray-50">
        <h3 className="text-xl font-semibold mb-4">
          {editingDboy ? "Edit Delivery Boy" : "Add New Delivery Boy"}
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <input
            value={editingDboy ? editingDboy.name : newDboyName}
            onChange={(e) =>
              editingDboy
                ? setEditingDboy({ ...editingDboy, name: e.target.value })
                : setNewDboyName(e.target.value)
            }
            placeholder="Delivery Boy Name"
            className="p-2 border rounded-md"
          />
          <input
            value={editingDboy ? editingDboy.phone : newDboyPhone}
            onChange={(e) =>
              editingDboy
                ? setEditingDboy({ ...editingDboy, phone: e.target.value })
                : setNewDboyPhone(e.target.value)
            }
            placeholder="Phone Number"
            className="p-2 border rounded-md"
          />
          {editingDboy && (
            <select
              value={editingDboy.status}
              onChange={(e) =>
                setEditingDboy({
                  ...editingDboy,
                  status: e.target.value as DeliveryBoy["status"],
                })
              }
              className="p-2 border rounded-md"
            >
              <option value="Active">Active</option>
              <option value="Inactive">Inactive</option>
              <option value="On Delivery">On Delivery</option>
            </select>
          )}
        </div>
        <div className="mt-4 flex space-x-2">
          <button
            onClick={editingDboy ? handleUpdateDboy : handleAddDeliveryBoy}
            disabled={loading}
            className={`px-4 py-2 text-white rounded-md transition duration-150 ${
              loading
                ? "bg-gray-400 cursor-not-allowed"
                : "bg-green-600 hover:bg-green-700"
            }`}
          >
            {loading
              ? "Saving..."
              : editingDboy
              ? "Update Delivery Boy"
              : "Add Delivery Boy"}
          </button>
          {editingDboy && (
            <button
              onClick={() => setEditingDboy(null)}
              className="px-4 py-2 bg-gray-500 text-white rounded-md hover:bg-gray-600"
            >
              Cancel Edit
            </button>
          )}
        </div>
      </div>

      {/* Delivery Boy List */}
      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-gray-200">
          <thead className="bg-gray-50">
            <tr>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Name
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Phone
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Status
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Current Basket
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Actions
              </th>
            </tr>
          </thead>
          <tbody className="bg-white divide-y divide-gray-200">
            {deliveryBoys.map((d) => (
              <tr key={d.id}>
                <td className="px-6 py-4 whitespace-nowrap text-sm font-medium text-gray-900">
                  {d.name}
                </td>
                <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                  {d.phone}
                </td>
                <td className="px-6 py-4 whitespace-nowrap">
                  <span
                    className={`px-2 inline-flex text-xs leading-5 font-semibold rounded-full ${getDboyStatusColor(
                      d.status
                    )}`}
                  >
                    {d.status}
                  </span>
                </td>
                <td className="px-6 py-4 text-sm text-gray-500">
                  {d.basket && d.basket.length > 0
                    ? `${d.basket.length} Orders (Total Weight: ${formatWeight(
                        d.basket.reduce((sum, b) => sum + b.weight, 0)
                      )})`
                    : "Empty"}
                </td>
                <td className="px-6 py-4 whitespace-nowrap text-sm font-medium">
                  <button
                    onClick={() => setEditingDboy(d)}
                    className="text-indigo-600 hover:text-indigo-900 mr-3"
                    >
                    Edit
                  </button>
                  <button
                    onClick={() => d.id && handleDeleteDeliveryBoy(d.id)}
                    className="text-red-600 hover:text-red-900"
                  >
                    Delete
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );

  // --- 6. Earnings Render (📊)
  const renderEarnings = () => (
    <div className="bg-white p-6 rounded-lg shadow-md">
      <h2 className="text-2xl font-semibold mb-6 text-gray-800">
        📊 Earnings & Analytics
      </h2>
      
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-8">
        <div className="bg-blue-50 p-4 rounded-lg shadow-sm">
          <p className="text-sm font-medium text-blue-700">Total Revenue</p>
          <p className="text-3xl font-bold text-blue-900 mt-1">
            {formatCurrency(totalRevenue)}
          </p>
        </div>
        <div className="bg-green-50 p-4 rounded-lg shadow-sm">
          <p className="text-sm font-medium text-green-700">Orders Delivered</p>
          <p className="text-3xl font-bold text-green-900 mt-1">
            {ordersCompleted}
          </p>
        </div>
        <div className="bg-yellow-50 p-4 rounded-lg shadow-sm">
          <p className="text-sm font-medium text-yellow-700">Avg. Order Value</p>
          <p className="text-3xl font-bold text-yellow-900 mt-1">
            {formatCurrency(averageOrderValue)}
          </p>
        </div>
      </div>

      <h3 className="text-xl font-semibold mt-8 mb-4 text-gray-800">
        Delivered Orders List ({deliveredOrders.length})
      </h3>
      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-gray-200">
          <thead className="bg-gray-50">
            <tr>
              <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                ID/Date
              </th>
              <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Customer
              </th>
              <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Total Amount
              </th>
              <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Delivered By
              </th>
            </tr>
          </thead>
          <tbody className="bg-white divide-y divide-gray-200">
            {deliveredOrders.length === 0 ? (
              <tr>
                <td colSpan={4} className="px-4 py-4 text-center text-gray-500">
                  No orders have been marked as Delivered yet.
                </td>
              </tr>
            ) : (
              deliveredOrders.map((o) => (
                <tr key={o.id}>
                  <td className="px-4 py-4 text-sm text-gray-900 max-w-xs truncate">
                    <span className="font-semibold block">{o.id?.substring(0, 8)}...</span>
                    <span className="text-xs text-gray-500">{o.orderDate}</span>
                  </td>
                  <td className="px-4 py-4 text-sm text-gray-500">
                    <span className="font-medium block">{o.name}</span>
                    <span className="text-xs text-gray-600 block">{o.phone}</span>
                  </td>
                  <td className="px-4 py-4 text-sm font-semibold text-green-700">
                    {formatCurrency(o.totalAmount)}
                  </td>
                  <td className="px-4 py-4 text-sm text-gray-500">
                    {o.deliveryBoyName || "N/A"}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <h3 className="text-xl font-semibold mt-8 mb-4 text-gray-800">
        Delivery Boy Activity
      </h3>
      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-gray-200">
          <thead className="bg-gray-50">
            <tr>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Name
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Status
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Current Orders
              </th>
            </tr>
          </thead>
          <tbody className="bg-white divide-y divide-gray-200">
            {deliveryBoys.map((d) => (
              <tr key={d.id}>
                <td className="px-6 py-4 whitespace-nowrap text-sm font-medium text-gray-900">
                  {d.name}
                </td>
                <td className="px-6 py-4 whitespace-nowrap">
                  <span
                    className={`px-2 inline-flex text-xs leading-5 font-semibold rounded-full ${getDboyStatusColor(
                      d.status
                    )}`}
                  >
                    {d.status}
                  </span>
                </td>
                <td className="px-6 py-4 text-sm text-gray-500">
                  {d.basket?.length || 0}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );

  // --- 7. Delivery Basket Render (🧺)
  const renderDboyBasket = () => (
    <div className="bg-white p-6 rounded-lg shadow-md">
      <h2 className="text-2xl font-semibold mb-6 text-gray-800">
        🧺 Delivery Basket Assignment
      </h2>
      <p className="text-sm text-gray-600 mb-4">
        Below are orders ready for dispatch, grouped by area code into
        deliverable baskets (max 10kg/basket).
      </p>

      <div className="space-y-6">
        {deliveryBaskets.length === 0 ? (
          <div className="p-4 bg-yellow-50 text-yellow-700 rounded-md">
            No orders are currently marked as "Ready to Dispatch" and unassigned.
          </div>
        ) : (
          deliveryBaskets.map((basket) => (
            <div
              key={basket.basketId}
              className="border p-4 rounded-lg shadow-sm bg-gray-50"
            >
              <div className="flex justify-between items-start mb-3 border-b pb-2">
                <h3 className="text-xl font-bold text-indigo-700">
                  {basket.basketId} - Area: {basket.areaCode}
                </h3>
                <div className="text-right">
                  <span className="font-semibold block">
                    {basket.totalItems} Items | {basket.orders.length} Orders
                  </span>
                  <span className="text-sm text-gray-600">
                    Total Weight: {formatWeight(basket.totalWeight)}
                  </span>
                </div>
              </div>

              {/* Assignment Form */}
              <div className="flex space-x-3 items-center mb-4 p-3 bg-indigo-50 rounded-md">
                <label className="text-sm font-medium text-indigo-800">
                  Assign to Delivery Boy:
                </label>
                <select
                  value={selectedBasketDeliveryBoy[basket.basketId]?.id || ""}
                  onChange={(e) => {
                    const dboy = deliveryBoys.find(
                      (d) => d.id === e.target.value
                    );
                    if (dboy) {
                      handleBasketDeliveryBoyChange(
                        basket.basketId,
                        dboy.id!,
                        dboy.name
                      );
                    }
                  }}
                  className="p-2 border rounded-md flex-1 min-w-[200px]"
                >
                  <option value="" disabled>
                    Select a Boy
                  </option>
                  {deliveryBoys.map((dboy) => (
                    <option key={dboy.id} value={dboy.id}>
                      {dboy.name} ({dboy.status})
                    </option>
                  ))}
                </select>
                <button
                  onClick={() => handleDispatchBasket(basket)}
                  disabled={
                    loading || !selectedBasketDeliveryBoy[basket.basketId]?.id
                  }
                  className={`px-4 py-2 text-white rounded-md transition duration-150 ${
                    loading || !selectedBasketDeliveryBoy[basket.basketId]?.id
                      ? "bg-gray-400 cursor-not-allowed"
                      : "bg-indigo-600 hover:bg-indigo-700"
                  }`}
                >
                  Dispatch Basket
                </button>
              </div>

              {/* Orders in Basket */}
              <h4 className="text-lg font-semibold mt-4 mb-2">Orders Included:</h4>
              <div className="space-y-2 max-h-60 overflow-y-auto pr-2">
                {basket.orders.map((order) => (
                  <div
                    key={order.id}
                    className="flex justify-between items-center text-sm p-2 border-l-4 border-indigo-400 bg-white shadow-xs rounded"
                  >
                    <div className="flex-1">
                      <span className="font-medium">{order.name}</span> (ID:
                      {order.id?.substring(0, 8)}...)
                    </div>
                    <div className="text-right">
                      <span className="font-semibold block">
                        {formatCurrency(order.totalAmount)}
                      </span>
                      <span className="text-xs text-gray-500">
                        {formatWeight(order.totalWeight)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );

  const renderCurrentView = () => {
    switch (currentView) {
      case "products":
        return renderProducts();
      case "categories":
        return renderCategories();
      case "orders":
        return renderOrders();
      case "customers":
        return renderCustomers();
      case "delivery":
        return renderDelivery();
      case "earnings":
        return renderEarnings();
      case "dboyBasket":
        return renderDboyBasket();
      default:
        return (
          <div className="text-center p-10 text-gray-500">
            Select a view from the sidebar.
          </div>
        );
    }
  };

  return (
    <div className="min-h-screen bg-gray-100 flex">
      {/* Sidebar */}
      <div className="w-64 bg-gray-800 text-white flex flex-col">
        <div className="p-4 text-2xl font-bold border-b border-gray-700">
          Admin Dashboard
        </div>
        <nav className="flex-1 p-4 space-y-2">
          {[
            { key: "orders", label: "📦 Orders" },
            { key: "dboyBasket", label: "🧺 Dispatch Baskets" },
            { key: "products", label: "🛍️ Products" },
            { key: "categories", label: "📁 Categories" },
            { key: "customers", label: "👥 Customers" },
            { key: "delivery", label: "🛵 Delivery Boys" },
            { key: "earnings", label: "📊 Earnings" },
          ].map((item) => (
            <button
              key={item.key}
              onClick={() => setCurrentView(item.key as DashboardView)}
              className={`w-full text-left p-3 rounded-lg transition duration-150 ${
                currentView === item.key
                  ? "bg-indigo-600 text-white font-semibold"
                  : "hover:bg-gray-700 text-gray-300"
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>
        <div className="p-4 border-t border-gray-700">
          <button
            onClick={handleLogout}
            className="w-full p-3 bg-red-600 rounded-lg font-semibold hover:bg-red-700 transition duration-150"
          >
            Logout
          </button>
        </div>
      </div>

      {/* Main Content */}
      <main className="flex-1 p-8 overflow-y-auto">
        {/* Notification Alert */}
        {notification && (
          <div
            className={`fixed top-4 right-4 z-50 p-4 rounded-lg shadow-xl text-white ${
              notification.type === "success"
                ? "bg-green-500"
                : notification.type === "error"
                ? "bg-red-500"
                : "bg-blue-500"
            }`}
            role="alert"
          >
            {notification.message}
          </div>
        )}

        {/* Loading Indicator */}
        {loading && (
          <div className="fixed inset-0 bg-black bg-opacity-30 flex items-center justify-center z-40">
            <div className="p-4 bg-white rounded-lg flex items-center shadow-lg">
              <svg
                className="animate-spin -ml-1 mr-3 h-5 w-5 text-indigo-500"
                xmlns="http://www.w3.org/2000/svg"
                fill="none"
                viewBox="0 0 24 24"
              >
                <circle
                  className="opacity-25"
                  cx="12"
                  cy="12"
                  r="10"
                  stroke="currentColor"
                  strokeWidth="4"
                ></circle>
                <path
                  className="opacity-75"
                  fill="currentColor"
                  d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                ></path>
              </svg>
              <span className="text-gray-700">Loading data...</span>
            </div>
          </div>
        )}

        {renderCurrentView()}
      </main>
    </div>
  );
}