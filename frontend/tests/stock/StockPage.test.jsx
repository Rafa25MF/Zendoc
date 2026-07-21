import { render, screen } from '@testing-library/react';
import { StockPage } from '../../src/modules/stock/StockPage';

jest.mock('../../src/modules/stock/hooks/useStock', () => ({
    useStock: () => ({
        products: [],
        locations: [],
        suppliers: [],
        purchaseOrders: [],
        loading: false,
        error: '',
        createProduct: jest.fn(),
        createSupplier: jest.fn(),
        adjustStock: jest.fn(),
        transferStock: jest.fn(),
        createPurchaseOrder: jest.fn()
    })
}));

describe('StockPage', () => {
    it('renders main sections', () => {
        render(<StockPage />);
        expect(screen.getByText('Estoque')).toBeInTheDocument();
        expect(screen.getByText('Novo produto')).toBeInTheDocument();
        expect(screen.getByText('Produtos cadastrados')).toBeInTheDocument();
        expect(screen.getByText('Fornecedores')).toBeInTheDocument();
    });
});
