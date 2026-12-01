import { createBrowserRouter, Navigate, redirect, type RouteObject } from 'react-router';

import { accessAction, curatorAction } from './actions';
import { curatorLoader, rootLoader } from './loaders';
import AppErrorBoundary from '../curator/layout/AppErrorBoundary';
import ProductShell from '../curator/layout/ProductShell';
import CuratorRoute from '../curator/routes/CuratorRoute';
import CuratorSectionRoute from '../curator/routes/CuratorSectionRoute';

const routes: RouteObject[] = [
  {
    path: '/',
    Component: ProductShell,
    ErrorBoundary: AppErrorBoundary,
    loader: rootLoader,
    children: [
      { index: true, element: <Navigate to='/curator' replace /> },
      {
        path: 'access',
        loader: () => redirect('/curator'),
        action: accessAction,
      },
      {
        path: 'investor',
        element: <Navigate to='/curator' replace />,
      },
      {
        path: 'curator',
        Component: CuratorRoute,
        loader: curatorLoader,
        action: curatorAction,
      },
      {
        path: 'curator/new/:step?',
        element: <Navigate to='/curator/management' replace />,
      },
      {
        path: 'curator/:section',
        Component: CuratorSectionRoute,
        loader: curatorLoader,
        action: curatorAction,
      },
      {
        path: 'operations',
        element: <Navigate to='/curator' replace />,
      },
    ],
  },
];

let router: ReturnType<typeof createBrowserRouter> | undefined;

export function getCuratorRouter() {
  return (router ??= createBrowserRouter(routes));
}
