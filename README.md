# Hydration Tracker

A React application for tracking daily water intake with camera-based bottle level detection.

## Project Structure

```
hydration-tracker/
├── src/
│   ├── components/
│   │   ├── HydrationTracker.tsx  # Main application component
│   │   └── Stat.tsx              # Reusable stat display component
│   ├── styles/
│   │   └── index.css             # Global styles with Tailwind directives
│   ├── utils/
│   │   └── hydrationUtils.ts     # Pure utility functions for calculations
│   └── main.tsx                  # Application entry point
├── public/
├── index.html                    # HTML entry point
├── package.json                  # Project dependencies and scripts
├── tsconfig.json                 # TypeScript configuration
├── tsconfig.node.json           # Node-specific TypeScript configuration
├── vite.config.ts               # Vite configuration
├── postcss.config.js            # PostCSS configuration
└── tailwind.config.js           # Tailwind CSS configuration
```

## Dependencies

### Production Dependencies
- react: ^18.2.0
- react-dom: ^18.2.0

### Development Dependencies
- @types/react: ^18.2.15
- @types/react-dom: ^18.2.7
- @vitejs/plugin-react: ^4.0.3
- autoprefixer: ^10.4.14
- postcss: ^8.4.27
- tailwindcss: ^3.3.3
- typescript: ^5.0.2
- vite: ^4.4.5

## Installation

```bash
# Clone the repository
git clone https://github.com/esmondo/hydration-tracker.git
cd hydration-tracker

# Install dependencies
npm install
```

## Running the Application

The application is configured to run on port 8080 and is accessible from other devices on your network.

```bash
# Start development server
npm run dev
```

Access the application at:
- Local: http://localhost:8080
- Network: http://<your-ip-address>:8080

## Building for Production

```bash
# Build the application
npm run build

# Preview the production build
npm run preview
```

## Features

- Track water intake with visual bottle level detection
- Camera-based scanning with refill detection
- Daily goal tracking
- Persistent storage of intake data
- Responsive design with Tailwind CSS