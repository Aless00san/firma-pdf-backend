import cookieParser from "cookie-parser";
import cors from "cors";
import dotenv from "dotenv";
import express, { Request, Response, NextFunction } from "express";
import docRoutes from "./routes/documents.routes";
import userRoutes from "./routes/users.routes";
import multer from "multer";

dotenv.config();
const app = express();

//JSON middleware
app.use(express.json());
// Cookie parser middleware
app.use(cookieParser());
// Cors Middleware
app.use(
  cors({
    origin: "http://localhost:5173",
    credentials: true,
  })
);
// Document routes
app.use("/api", docRoutes);
// User routes
app.use("/users", userRoutes);

// Test route
app.get("/", (req, res) => {
  res.send("Server running with Node + TS + Express!");
});

app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
  if (err instanceof multer.MulterError) {
    if (err.code === "LIMIT_FILE_SIZE") {
      return res.status(413).json({
        error: "The file exceeds the limit of 50MB",
        type: "file_too_large",
      });
    }

    return res.status(400).json({
      error: `Error de subida: ${err.message}`,
      type: err.code,
    });
  }
});

// Start server
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
